"""Export the playground's pose library from NVIDIA's bundled SOMA sample clips.

Everything this script writes under playground/data/nvidia_samples/ is DERIVED FROM THE NVIDIA SAMPLE CLIPS
(NVIDIA Sample Data Evaluation License: internal evaluation only). It stays local. To make the playground public,
replace that folder with poses of your own in the same format (see playground/src/posesource.js).

The skeleton (playground/data/soma_skeleton.json) comes from the SOMA body model, not from the clips.

What is exported, all in the Python apps' world space (Z up; model_to_runtime applied to every root):
  * modes:      the Smart Primitive documents of the locomotion blend spaces (Forward 1D, Strafing 2D, Crouching 2D,
                styles 1D), exactly as the app's SmartPrimitiveAssetPool prepares them (hips_constrained sampling,
                node transforms), so the JS blend space sees the same four target poses as Scene Preview.
  * primitives: the interaction documents (avoidance / duck-under, jump 0.5 m, vault 0.75 m, sit) with their node
                hierarchy, raw target poses, generation settings, interaction boxes, pivot rules and sequences, so
                the JS side can place them around its own objects and align pivots like the Python runtime does.
  * clips:      the idle loops, the crouch idle and the sitting loop at 30 Hz, made loopable like ClipRegistry.
  * library:    4-pose windows (30 Hz) sampled across every bundled SOMA clip, for the pose-to-pose mode.
Each target and library entry records the clip file and time it came from.

Run from the MotionBricks clone root (its uv environment):
    .venv/Scripts/python.exe ../playground/py/export_pose_library.py
"""
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
import warp as wp

HERE = Path(__file__).resolve().parent
PG = HERE.parent
MB = PG.parent / "motionbricks"
sys.path.insert(0, str(MB))

wp.config.quiet = True
wp.init()
wp.set_device("cuda:0")

from app.runtime.common.rig import load_rig_assets  # noqa: E402
from app.runtime.common.io.smart_primitive_document import (  # noqa: E402
    build_runtime_smart_primitive_data, load_smart_primitive_document)
from motionbricks.model.contract import ModelRig  # noqa: E402

OUT = PG / "data" / "nvidia_samples"
SP = MB / "assets" / "smart_primitives" / "soma"
CLIPS = MB / "assets" / "motions" / "soma"
RATE = 30.0

assets = load_rig_assets(ModelRig.SOMA)
skel = assets.model.skeleton
m2r = assets.model_to_runtime
J = skel.num_joints
reg = assets.clip_registry

blob = []          # float32 chunks
blob_len = [0]


def put(arr):
    a = np.ascontiguousarray(np.asarray(arr, dtype=np.float32)).reshape(-1)
    off = blob_len[0]
    blob.append(a)
    blob_len[0] += a.size
    return {"offset": off, "shape": list(np.asarray(arr).shape)}


def tf(t):
    return [float(x) for x in (*t.p, *t.q)]


def rel(p):
    return Path(p).resolve().relative_to(MB).as_posix()


def sample_window(anim, t0, n=4, root_offset=None):
    """n poses at 30 Hz from t0, root_offset applied to the root (the app's clip.sample)."""
    out = np.zeros((n, J, 7), np.float32)
    buf = wp.empty(J, dtype=wp.transform)
    for i in range(n):
        if root_offset is None:
            anim.sample(float(t0 + i / RATE), buf)
        else:
            anim.sample(float(t0 + i / RATE), buf, root_offset=root_offset)
        out[i] = buf.numpy().reshape(J, 7)
    return out


def doc_sources(doc_json):
    """node name -> the clip and time its target pose was authored from."""
    src = {}

    def walk(n):
        for c in n["components"]:
            if c["type"] == "target_pose":
                src[n["name"]] = {"clip": "assets/" + str(Path(c["clip"]).as_posix()).split("../")[-1],
                                  "time": c["sample_time_seconds"], "frame": c["frame_index"],
                                  "playback_mode": c["playback_mode"], "hips_constrained": c["hips_constrained"]}
        for ch in n["children"]:
            walk(ch)
    walk(doc_json["root"])
    return src


def export_primitive(name):
    path = SP / f"{name}.smart_primitive.json"
    authoring, _, _ = load_smart_primitive_document(reg, skel.reference_local_transforms, m2r, path)
    data = build_runtime_smart_primitive_data(authoring)
    src = doc_sources(json.loads(path.read_text()))
    targets = []
    for ti, node in enumerate(data.target_node_indices):
        p = data.target_inference_params[ti]
        nm = data.node_names[int(node)]
        targets.append({
            "node": int(node), "name": nm,
            "poses": put(np.asarray(data.target_poses[ti * 4:(ti + 1) * 4]).reshape(4, J, 7)),
            "params": {"transition_early_by_frames": p.transition_early_by_frames, "num_poses_to_use": p.num_poses_to_use,
                       "ik_pin_mask": int(p.ik_pin_mask),
                       "allowed_token_counts": list(p.allowed_token_counts) if p.allowed_token_counts else None},
            "source": src.get(nm),
        })
    pivots = []
    for node, pv in zip(data.pivot_node_indices, data.pivots):
        pivots.append({"node": int(node), "motion_direction": list(pv.motion_direction),
                       "operation_order": pv.operation_order.value, "translation_axis": pv.translation_axis.value,
                       "translation_constraint": pv.translation_constraint.value,
                       "line_min_offset": pv.line_min_offset, "line_max_offset": pv.line_max_offset,
                       "rotation_axis": pv.rotation_axis.value, "rotation_constraint": pv.rotation_constraint.value,
                       "cone_half_angle_degrees": pv.cone_half_angle_degrees, "cone_side": pv.cone_side.value})
    return {
        "file": rel(path),
        "nodes": [{"name": data.node_names[i], "parent": int(data.node_parent_indices[i]),
                   "local": [float(x) for x in data.node_local_transforms[i]]} for i in range(len(data.node_names))],
        "targets": targets,
        "boxes": [{"node": int(n), "half_extents": [float(x) for x in h]}
                  for n, h in zip(data.box_node_indices, data.box_half_extents)],
        "pivots": pivots,
        "sequences": [{"name": s.name, "nodes": list(s.node_indices), "start_speed": float(s.start_speed),
                       "pivot_node": int(s.pivot_node_index)} for s in data.sequences],
    }


def export_clip(path, loop, max_seconds=20.0):
    anim = reg.load_looping(path) if loop else reg.load(path).animation
    dur = max(anim.num_frames - 1, 1) / anim.sample_rate
    dur = min(dur, max_seconds) if not loop else dur
    n = int(math.floor(dur * RATE)) + 1
    frames = sample_window(anim, 0.0, n, root_offset=m2r)
    return {"file": rel(path), "loop": loop, "sample_rate": RATE, "source_duration": float(dur),
            "frames": put(frames)}


def main():
    t0 = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    out = {
        "format": "mb-playground.pose-library", "version": 1,
        "derived_from": "NVIDIA MotionBricks bundled SOMA sample clips (assets/motions/soma) and Smart Primitive "
                        "documents (assets/smart_primitives/soma). NVIDIA Sample Data Evaluation License: internal "
                        "evaluation only. Do not redistribute.",
        "space": "world, Z up (the Python apps' runtime space); model_to_runtime is applied to every root",
        "model_to_runtime": tf(m2r), "sample_rate": RATE, "joints": J,
        "pose_layout": "[pose][joint][px,py,pz,qx,qy,qz,qw] local joint transforms, root first",
        "modes": {}, "primitives": {}, "clips": {}, "library": [],
    }
    for name in ("locomotion_bs1_linear", "locomotion_bs2_directional", "locomotion_bs2_directional_crouch",
                 "locomotion_style_variations_bs1_linear"):
        out["modes"][name] = export_primitive(name)
    for name in ("avoidance", "jump_0_5m", "jump_0_75m", "sit"):
        out["primitives"][name] = export_primitive(name)
    idle = CLIPS / "locomotion" / "idle"
    for p in ("idle_loop_001__A268", "neutral_looking_around_R_001__A542", "warm_up_neck_001__A359",
              "legs_relax_002__A407", "crouch_idle_001__A529"):
        out["clips"][p] = export_clip(idle / f"{p}.bvh", loop=True)
    out["clips"]["sit_on_chair_loop"] = export_clip(CLIPS / "sitting" / "sit_on_chair_loop.bvh", loop=True)

    # library: 4-pose windows every `step` seconds of every bundled clip, in source placement (m2r applied)
    for bvh in sorted(CLIPS.rglob("*.bvh")):
        anim = reg.load(bvh).animation
        dur = (anim.num_frames - 1) / anim.sample_rate
        step = 1.0 if dur <= 12 else dur / 12
        t = 0.0
        k = 0
        while t + 3 / RATE <= dur and k < 12:
            out["library"].append({"id": f"{bvh.stem}@{t:.2f}", "clip": rel(bvh), "time": round(t, 4),
                                   "category": bvh.parent.relative_to(CLIPS).as_posix(),
                                   "poses": put(sample_window(anim, t, 4, root_offset=m2r))})
            t += step
            k += 1
    arr = np.concatenate(blob)
    (OUT / "pose_library.bin").write_bytes(arr.astype("<f4").tobytes())
    out["bin"] = {"file": "pose_library.bin", "floats": int(arr.size)}
    (OUT / "pose_library.json").write_text(json.dumps(out, indent=1))
    skel_out = {"source": "SOMA body model skeleton (motionbricks io_utils.get_soma_human_model)",
                "names": list(skel.joint_names), "parents": [int(x) for x in skel.parent_indices.numpy()],
                "reference": skel.reference_local_transforms.numpy().reshape(J, 7).tolist()}
    (PG / "data" / "soma_skeleton.json").write_text(json.dumps(skel_out))
    print(f"modes {len(out['modes'])} primitives {len(out['primitives'])} clips {len(out['clips'])} "
          f"library {len(out['library'])} floats {arr.size} ({arr.size * 4 / 2**20:.1f} MiB) in {time.time() - t0:.1f}s")


main()

"""Make the reference test vectors for the browser port.

Runs the official MotionBricks SOMA engine (TensorRT, Warp encode/decode/endpoint correction) and, on the
same encoded inputs, ONNX Runtime CPU (exact FP32). Writes web/data/ref_<prec>.json with, per case and per
generation: the context and target poses (local joint transforms, 77-joint SOMA skeleton, p xyz + q xyzw),
the encoded graph inputs, the raw graph outputs, and the decoded, trimmed and corrected output poses, for
both TensorRT and ONNX Runtime. Chains feed each backend's own last 4 output poses back as the next context.

Run from the MotionBricks clone root:  uv run python ../web/py/make_ref.py [fp32|fp16]
"""
import json
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
WEB = HERE.parent
sys.path.insert(0, str(WEB.parent / "out" / "py"))

import warp as wp  # noqa: E402

wp.init()
wp.set_device("cuda:0")

from common import Soma, Ragdom, Retargeter, load_ragdom, hip_heading, R  # noqa: E402
from motionbricks.io.bvh import load_bvh  # noqa: E402
from motionbricks.model.config import MotionBricksInferenceConfig  # noqa: E402
from motionbricks.model.contract import valid_frame_count  # noqa: E402
from motionbricks.model.soma.contract import SOMA_N1_FP32_ONNX_PATH, SOMA_N1_FP16_ONNX_PATH  # noqa: E402
from motionbricks.model.soma.engine import MotionBricksSOMAEngine  # noqa: E402
from motionbricks.inference.builder import TensorRTBuildOptions  # noqa: E402
from motionbricks.utils.space_conversion_utils import FacingDirectionType, SpaceConverter  # noqa: E402
import onnxruntime as ort  # noqa: E402

PREC = sys.argv[1] if len(sys.argv) > 1 else "fp32"
MB = WEB.parent / "motionbricks"
CLIPS = MB / "assets" / "motions" / "soma"
INPUTS = ["global_root_values", "has_global_root_values", "local_root_values", "has_local_root_values",
          "local_poses", "has_local_poses", "allowed_pred_num_tokens"]
OUTPUTS = ["pred_global_motions", "pred_num_tokens"]

soma = Soma()
meta, rcases = load_ragdom()
rag = Ragdom(meta)
rt = Retargeter(soma, rag)


def engine_for(m2r):
    if PREC == "fp32":
        return MotionBricksSOMAEngine(SOMA_N1_FP32_ONNX_PATH, model_to_runtime=m2r)
    return MotionBricksSOMAEngine(SOMA_N1_FP16_ONNX_PATH, model_to_runtime=m2r,
                                  build_options=TensorRTBuildOptions(enable_fp16=True),
                                  cache_dir=str(WEB / "build" / "trt-cache"))


onnx_path = SOMA_N1_FP32_ONNX_PATH if PREC == "fp32" else SOMA_N1_FP16_ONNX_PATH
so = ort.SessionOptions()
so.intra_op_num_threads = 8
sess = ort.InferenceSession(str(onnx_path), so, providers=["CPUExecutionProvider"])


def sample_clip(clip, t, root_offset=None):
    buf = wp.empty(soma.J, dtype=wp.transform)
    if root_offset is None:
        clip.sample(float(t), buf)
    else:
        clip.sample(float(t), buf, root_offset=root_offset)
    return buf.numpy().astype(np.float64)


def clip_window(clip, t_end, n=4, root_offset=None):
    return np.stack([sample_clip(clip, t_end - (n - 1 - i) / 30.0, root_offset) for i in range(n)])


def heading_of(local):
    return hip_heading(soma.fk_pos(local), soma)[0]


def place(poses, heading, xz):
    own = heading_of(poses[0])
    q = R.from_rotvec([0, heading - own, 0])
    base = poses[0, 0, :3].copy()
    out = poses.copy()
    for i in range(len(poses)):
        rel = q.apply(poses[i, 0, :3] - base)
        out[i, 0, 3:7] = (q * R.from_quat(poses[i, 0, 3:7])).as_quat()
        out[i, 0, 0] = xz[0] + rel[0]
        out[i, 0, 2] = xz[1] + rel[2]
        out[i, 0, 1] = poses[i, 0, 1]
    return out


def rest_ctx(name):
    return np.stack([rt.retarget(f)[0] for f in rcases[name]["frames"]])


class Runner:
    def __init__(self, m2r):
        self.e = engine_for(m2r)
        self.ctx = self.e.create_input(soma.sk)
        self.tgt = self.e.create_input(soma.sk)
        self.out = self.e.create_output(soma.sk)

    def close(self):
        self.e.close()

    def run(self, ctx, tgt, cfg):
        """One generation through TensorRT, then the same encoded inputs through ONNX Runtime (decoded with the
        engine's own decode and endpoint-correction kernels). Returns dict."""
        e = self.e
        with wp.ScopedStream(e.stream):
            self.ctx.update_from_poses(wp.array(np.ascontiguousarray(ctx, np.float32), dtype=wp.transform), stream=e.stream)
            self.tgt.update_from_poses(wp.array(np.ascontiguousarray(tgt, np.float32), dtype=wp.transform), stream=e.stream)
            e.generate_animation(self.ctx, self.tgt, self.out, config=cfg)
            e.synchronize()
            n = self.out.num_frames
            res = {"inputs": {k: e.device_tensor(k).numpy().copy() for k in INPUTS}}
            trt_raw = {k: e.device_tensor(k).numpy().copy() for k in OUTPUTS}
            trt_poses = self.out.poses.numpy()[:n].copy()
            trt_contacts = self.out.foot_contacts.numpy()[:n].copy()
            # ONNX Runtime on the same encoded inputs
            feeds = {k: res["inputs"][k] for k in INPUTS}
            ort_out = dict(zip(OUTPUTS, sess.run(OUTPUTS, feeds)))
            ort_out["pred_num_tokens"] = ort_out["pred_num_tokens"].astype(np.int32)
            e.device_tensor("pred_global_motions").assign(ort_out["pred_global_motions"].astype(np.float32))
            e.device_tensor("pred_num_tokens").assign(ort_out["pred_num_tokens"])
            e._decode_generated_poses(self.out)
            if cfg.correct_generated_diff:
                e._post_process_generated_poses(self.ctx, self.tgt, self.out)
            e.synchronize()
            m = valid_frame_count(int(ort_out["pred_num_tokens"][0]))
            ort_poses = self.out.poses.numpy()[:m].copy()
            ort_contacts = self.out.foot_contacts.numpy()[:m].copy()
        res["trt"] = {"raw": trt_raw, "poses": trt_poses, "contacts": trt_contacts}
        res["ort"] = {"raw": ort_out, "poses": ort_poses, "contacts": ort_contacts}
        return res


def tolist(x, nd=None):
    # full precision: float32 arrays round-trip exactly through float64 JSON numbers. (Rounding the inputs once
    # turned a -4.4e-8 heading cosine into -0.0, which flips the model's atan-based heading by pi.)
    a = np.asarray(x)
    if nd is not None:
        return np.round(a.astype(np.float64), nd).tolist()
    return a.astype(np.float64).tolist()


def case(name, desc, m2r_key, ctx, targets, allowed=tuple(range(8, 15)), runners=None):
    """targets: list of (k,J,7) arrays, one per generation (chained)."""
    r = runners[m2r_key]
    cfg = MotionBricksInferenceConfig(allowed_token_counts=tuple(allowed))
    gens = []
    ctx_trt = ctx.copy()
    ctx_ort = ctx.copy()
    for gi, tgt in enumerate(targets):
        a = r.run(ctx_trt, tgt, cfg)
        g = {"target": tolist(tgt), "trt": {}, "ort": {}}
        g["trt"]["inputs"] = {k: tolist(v[0]) for k, v in a["inputs"].items()}
        g["trt"]["pred_num_tokens"] = int(a["trt"]["raw"]["pred_num_tokens"][0])
        g["trt"]["pred_global_motions"] = tolist(a["trt"]["raw"]["pred_global_motions"][0])
        g["trt"]["poses"] = tolist(a["trt"]["poses"])
        g["trt"]["contacts"] = tolist(a["trt"]["contacts"], 5)
        # ONNX Runtime chain: its own context
        b = a if gi == 0 else r.run(ctx_ort, tgt, cfg)
        g["ort"]["inputs"] = {k: tolist(v[0]) for k, v in b["inputs"].items()}
        g["ort"]["pred_num_tokens"] = int(b["ort"]["raw"]["pred_num_tokens"][0])
        g["ort"]["pred_global_motions"] = tolist(b["ort"]["raw"]["pred_global_motions"][0])
        g["ort"]["poses"] = tolist(b["ort"]["poses"])
        g["ort"]["contacts"] = tolist(b["ort"]["contacts"], 5)
        # graph-level check on the TensorRT chain's inputs: ORT raw vs TRT raw
        g["raw_trt_vs_ort_maxabs"] = float(np.abs(a["trt"]["raw"]["pred_global_motions"] - a["ort"]["raw"]["pred_global_motions"]).max()) \
            if int(a["trt"]["raw"]["pred_num_tokens"][0]) == int(a["ort"]["raw"]["pred_num_tokens"][0]) else None
        g["tokens_trt_ort_same_input"] = [int(a["trt"]["raw"]["pred_num_tokens"][0]), int(a["ort"]["raw"]["pred_num_tokens"][0])]
        gens.append(g)
        ctx_trt = a["trt"]["poses"][-4:].astype(np.float64)
        ctx_ort = b["ort"]["poses"][-4:].astype(np.float64)
        print(f"  {name} gen {gi}: tokens trt {g['trt']['pred_num_tokens']} ort {g['ort']['pred_num_tokens']} "
              f"raw|trt-ort| {g['raw_trt_vs_ort_maxabs']}")
    m2r = runners[m2r_key + "_tx"]
    return {"name": name, "desc": desc, "model_to_runtime": [float(x) for x in m2r],
            "allowed_token_counts": list(allowed), "correct_generated_diff": True, "heading_alignment": [1.0, 0.0],
            "context": tolist(ctx), "gens": gens}


def main():
    t0 = time.time()
    ident = wp.transform_identity()
    zup = SpaceConverter(FacingDirectionType.MUJOCO).convert_transform(wp.transform_identity())
    runners = {"id": Runner(ident), "id_tx": list(ident), "zup": Runner(zup), "zup_tx": list(zup)}
    cases = []

    walk = load_bvh(str(CLIPS / "locomotion/bs_1d_linear/Neutral_walk_forward_002__A057.bvh"), soma.sk)
    sit = load_bvh(str(CLIPS / "sitting/sit_on_chair_stop_R_001__A047.bvh"), soma.sk)
    # 1. walk control: context ends at 1.0 s, 4 target poses starting at 1.8 s
    cases.append(case("walk", "walk clip context (ends 1.0 s) -> walk clip 4 target poses (1.8 s)", "id",
                      clip_window(walk, 1.0), [clip_window(walk, 1.8 + 3 / 30.0)], runners=runners))
    # 2. chair-stand control: seated context -> the clip's final standing pose
    ctx = clip_window(sit, 0.1)
    tgt = clip_window(sit, sit.duration)
    cases.append(case("chair_stand", "chair-sit clip seated (0.1 s) -> its own final standing pose (1 target pose)", "id",
                      ctx, [tgt[:1]], runners=runners))
    # 3./4. lying-rest get-ups (ragdom rest poses retargeted to SOMA) -> retargeted stance
    STAND = rest_ctx("stand/1")
    for label, key, hmode in (("getup_supine", "push180/1", "feet"), ("getup_prone", "push0/1", "head")):
        ctx = rest_ctx(key)
        p = soma.fk_pos(ctx[-1])
        hips = p[soma.idx["Hips"]]
        if hmode == "feet":
            v = 0.5 * (p[soma.idx["LeftFoot"]] + p[soma.idx["RightFoot"]]) - hips
        else:
            v = p[soma.idx["Head"]] - hips
        hd = float(np.arctan2(v[0], v[2]))
        tgt = place(STAND, hd, (float(hips[0]), float(hips[2])))
        cases.append(case(label, f"ragdom rest pose {key} -> retargeted stance at the hips, heading toward the {hmode}",
                          "id", ctx, [tgt[:1]], runners=runners))
    # 5. 3-generation chain in Z-up world space (as generate_once.py), 4 target poses each, all token counts allowed
    zt = wp.transform(*zup) if not isinstance(zup, wp.transform) else zup
    ctx = clip_window(walk, 1.0, root_offset=zt)
    tg = [clip_window(walk, t + 3 / 30.0, root_offset=zt) for t in (1.8, 3.4, 5.0)]
    cases.append(case("chain3_zup", "3 chained generations on the walk clip in Z-up world space (model_to_runtime = "
                      "MuJoCo Z-up), targets at 1.8, 3.4, 5.0 s, context = previous output's last 4 poses, tokens 6-16",
                      "zup", ctx, tg, allowed=tuple(range(6, 17)), runners=runners))

    skel = {"names": soma.names, "parents": [int(x) for x in soma.parent], "reference": tolist(soma.ref)}
    out = {"precision": PREC, "skeleton": skel, "cases": cases,
           "model_joints": json.loads((MB / "motionbricks/assets/onnx/soma/soma_n1.json").read_text()).get("joint_names")}
    dst = WEB / "data" / f"ref_{PREC}.json"
    dst.parent.mkdir(exist_ok=True)
    dst.write_text(json.dumps(out, separators=(",", ":")))
    print("wrote", dst, dst.stat().st_size, "bytes in", round(time.time() - t0, 1), "s")
    runners["id"].close()
    runners["zup"].close()


if __name__ == "__main__":
    main()

"""Edit a Studio motion in a separate background Blender process.

blender --background --factory-startup --disable-autoexec --python-exit-code 1 \
    --python studio/blender-pose.py -- make --motion motions.json --clip 1 --output take.blend
blender --background --disable-autoexec take.blend --python-exit-code 1 \
    --python studio/blender-pose.py -- export --output edited.json

Studio opens edited.json directly. For the low-level controller interchange,
choose a --target from the starter pack and export with --slot, --credit and --rights.
"""
import argparse
import array
import hashlib
import json
import math
import re
from pathlib import Path
import sys
import zipfile

import bpy
from mathutils import Matrix, Quaternion, Vector

ROOT = Path(__file__).resolve().parent
AXES = "+X forward / +Y left / +Z up"


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def transform(row):
    x, y, z, qx, qy, qz, qw = row
    return Matrix.LocRotScale(Vector((x, y, z)), Quaternion((qw, qx, qy, qz)).normalized(), None)


def fk(pose, parents):
    world = []
    for j, row in enumerate(pose):
        m = transform(row)
        world.append(world[parents[j]] @ m if parents[j] >= 0 else m)
    return world


def label(value):
    if not isinstance(value, str) or not 0 < len(value.strip()) <= 64 or re.search(r"[\\/\x00-\x1f\x7f]", value):
        raise ValueError("Use a motion label of 1–64 characters without slashes")
    return value.strip()


def studio_clip(path, number, rig):
    """Read one Studio clip without extracting or executing archive contents."""
    limit = 100 * 1024 * 1024
    if path.stat().st_size > limit:
        raise ValueError("Studio imports are limited to 100 MiB")
    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path) as pack:
            entry = pack.getinfo("motions.json")
            if entry.file_size > limit or entry.compress_type != zipfile.ZIP_STORED:
                raise ValueError("Expected an uncompressed Studio motions.json")
            data = json.loads(pack.read(entry))
    else:
        data = read(path)
    if (data.get("format") != "motionbricks-1" or data.get("fps") != 30 or
            data.get("units") != "metres" or data.get("axes") != "+X forward, +Y left, +Z up" or
            data.get("joints") != rig["names"] or data.get("parents") != rig["parents"]):
        raise ValueError("Expected a MotionBricks Studio export for this skeleton")
    clips = data["clips"]
    if not 1 <= number <= len(clips) <= 64:
        raise ValueError("Choose a clip number from 1 to "+str(len(clips)))
    clip = clips[number-1]
    frames = clip["frames"]
    focus = clip.get("focus", 0)
    if not 0 <= focus < len(frames) <= 601 or not isinstance(focus, int) or not isinstance(clip["loop"], bool):
        raise ValueError("Expected 1–601 Studio frames with a valid focus frame")
    for pose in frames:
        if len(pose) != len(rig["names"]):
            raise ValueError("Unexpected joint count")
        for j, row in enumerate(pose):
            if (len(row) != 7 or not all(math.isfinite(v) for v in row)
                    or abs(math.hypot(*row[3:])-1) > .001
                    or (not j and max(map(abs, row[:3])) > 100)
                    or (j and math.dist(row[:3], rig["reference"][j][:3]) > .0001)):
                raise ValueError("Invalid Studio transform at "+rig["names"][j])
    # SOMA's reference rig is Y-up. Only the root needs changing for Z-up.
    rest = list(rig["reference"])
    x, y, z, qx, qy, qz, qw = rest[0]
    q = Quaternion((.5, .5, .5, .5)) @ Quaternion((qw, qx, qy, qz))
    rest[0] = [z, x, y, q.x, q.y, q.z, q.w]
    return rest, frames, focus, label(clip["label"]), clip["loop"]


def source(pack, target, rig):
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,35}", pack):
        raise ValueError("Use a Studio pack name")
    folder = ROOT / "packs" / pack
    meta = read(folder / "pose_library.json")
    buf = (folder / "pose_library.bin").read_bytes()
    if hashlib.sha256(buf).hexdigest() != meta["bin"]["sha256"] or meta["joint_names"] != rig["names"]:
        raise ValueError("Pose pack and rig mismatch")
    floats = array.array("f")
    floats.frombytes(buf)
    if sys.byteorder != "little":
        floats.byteswap()

    def unpack(ref):
        start = ref["offset"]
        n, joints, width = ref["shape"]
        return [[list(floats[start + (f*joints+j)*width:start + (f*joints+j+1)*width])
                 for j in range(joints)] for f in range(n)]

    neutral = unpack(meta["clips"][meta["playback"]["standing"][0]]["frames"])[0]
    if target in meta["clips"]:
        frames = unpack(meta["clips"][target]["frames"])
    else:
        ref = next((item["poses"] for item in meta["library"] if item["id"] == target), None)
        if not ref:
            raise ValueError("Target must be a pose ID or loop name from the selected pack")
        frames = unpack(ref)
    focus = meta["clips"].get(target, {}).get("focus")
    return neutral, frames, focus, target, target in meta["clips"]


def mannequin(obj, names, bind):
    # A low-cost, individually weighted preview. The exporter reads bones only.
    vertices, faces, owners, colors = [], [], {}, []
    index = {n: i for i, n in enumerate(names)}

    def part(a, b, radius, end, color=0, ratio=1.0):
        p = bind[index[a]].translation
        axis = bind[index[b]].translation - p
        if axis.length < .00001:
            return
        d = axis.normalized()
        u = d.cross(Vector((1, 0, 0)))
        if u.length < .01:
            u = d.cross(Vector((0, 0, 1)))
        u.normalize()
        v = d.cross(u)
        first = len(vertices)
        size = 12
        for t, r in [(-.06, .5*radius), (.03, radius), (.92, end), (1.04, end*.46)]:
            for k in range(size):
                phase = 2*math.pi*k / size
                vertices.append(p+axis*t + (u*math.cos(phase) + v*(ratio*math.sin(phase)))*r)
        owners.setdefault(a, []).extend(range(first, len(vertices)))
        faces.append(tuple(first+i for i in reversed(range(size))))
        colors.append(color)
        for j in range(3):
            for i in range(size):
                x, y = first+j*size+i, first+j*size+(i+1) % size
                faces.append((x, y, y+size, x+size))
                colors.append(color)
        faces.append(tuple(first+3*size+i for i in range(size)))
        colors.append(color)

    part("Hips", "Spine1", .147, .136, 1, .7)
    part("Spine1", "Spine2", .133, .126, 0, .7)
    part("Spine2", "Chest", .128, .147, 0, .7)
    part("Chest", "Neck1", .147, .167, 0, .71)
    part("Neck1", "Head", .05, .062, 2)
    part("Head", "HeadEnd", .08, .095, 2)
    for s in ["Left", "Right"]:
        part(s+"Shoulder", s+"Arm", .066, .068)
        part(s+"Arm", s+"ForeArm", .068, .048)
        part(s+"ForeArm", s+"Hand", .049, .032, 2)
        part(s+"Hand", s+"HandMiddle2", .038, .035, 2)
        part(s+"Leg", s+"Shin", .086, .062, 1)
        part(s+"Shin", s+"Foot", .059, .04, 1)
        part(s+"Foot", s+"ToeBase", .053, .048, 3)
        part(s+"ToeBase", s+"ToeEnd", .044, .03, 3)
        for digit in ["Thumb", "Index", "Middle", "Ring", "Pinky"]:
            root = s+"Hand"+digit
            chain = [root+str(n) for n in range(1, 4 if digit == "Thumb" else 5)] + [root+"End"]
            for a, b in zip(chain, chain[1:]):
                part(a, b, .009, .008, 2)
    mesh = bpy.data.meshes.new("Workshop mannequin")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    view = bpy.data.objects.new("Preview • hide for bones only", mesh)
    bpy.context.collection.objects.link(view)
    for title, rgb in [("Ivory", (.86, .86, .84)), ("Pearl", (.68, .71, .73)),
                       ("Ceramic", (.77, .79, .8)), ("Graphite", (.08, .09, .11))]:
        m = bpy.data.materials.new(title)
        m.diffuse_color = (*rgb, 1.)
        mesh.materials.append(m)
    for poly, color in zip(mesh.polygons, colors):
        poly.material_index = color
        poly.use_smooth = True
    for name, group in owners.items():
        view.vertex_groups.new(name=name).add(group, 1, "REPLACE")
    view.modifiers.new("Pose", "ARMATURE").object = obj
    view.hide_select = True


def make(opts, rig):
    if bpy.data.filepath:
        raise ValueError("Start from a fresh Blender process to make the template")
    if opts.motion:
        rest, frames, focus, title, loop = studio_clip(opts.motion, opts.clip, rig)
    else:
        rest, frames, focus, title, loop = source(opts.pack, opts.target, rig)
    names, parents = rig["names"], rig["parents"]
    bind = fk(rest, parents)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    arm = bpy.data.armatures.new("SOMA · MotionBricks Studio")
    arm.display_type = "STICK"
    obj = bpy.data.objects.new("MotionBricks Studio controls", arm)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    obj.show_in_front = True
    obj["motionbricks_rig"] = 1
    obj["starting_target"] = title
    obj["motion_loop"] = loop
    bpy.ops.object.mode_set(mode="EDIT")
    bones = []
    for i, name in enumerate(names):
        b = arm.edit_bones.new(name)
        b.head = bind[i].translation
        candidates = [j for j, p in enumerate(parents) if p == i]
        preferred = {"Head": "HeadEnd", "Hips": "Spine1", "Chest": "Neck1",
                     "LeftHand": "LeftHandMiddle2", "RightHand": "RightHandMiddle2"}
        if name in preferred:
            nxt = names.index(preferred[name])
        else:
            nxt = candidates[0] if candidates else None
        line = bind[nxt].translation-b.head if nxt is not None else Vector((0, 0, 0))
        if line.length < .004:
            line = (b.head-bind[parents[i]].translation).normalized()*.02
        if line.length < .004:
            line = Vector((0, 0, .02))
        b.tail = b.head + line
        b.use_connect = False
        if parents[i] >= 0:
            b.parent = bones[parents[i]]
        bones.append(b)
    bpy.ops.object.mode_set(mode="OBJECT")
    mannequin(obj, names, bind)
    scene = bpy.context.scene
    scene.render.fps = 30
    scene.render.fps_base = 1
    scene.frame_start = 1
    scene.frame_end = len(frames)
    scene.unit_settings.system = "METRIC"
    for i, name in enumerate(names):
        bone = obj.pose.bones[name]
        bone.rotation_mode = "QUATERNION"
        bone.lock_location = (i != 0,)*3
        bone.lock_scale = (True,)*3
        bone.bone["motionbricks_bind_quaternion"] = list(bind[i].to_quaternion())
    # Basis rotations are in Blender's own edit-bone axes. The bind
    # correction maps them to and from the original joint-coordinate frames.
    rest_matrices = [obj.data.bones[n].matrix_local.copy() for n in names]
    correction = [bind[i].inverted() @ b for i, b in enumerate(rest_matrices)]
    previous = {}
    for f, pose in enumerate(frames, 1):
        world = fk(pose, parents)
        posed = [w @ c for w, c in zip(world, correction)]
        for i, name in enumerate(names):
            b = obj.pose.bones[name]
            k = parents[i]
            rel = rest_matrices[i] if k < 0 else rest_matrices[k].inverted() @ rest_matrices[i]
            motion = posed[i] if k < 0 else posed[k].inverted() @ posed[i]
            local = rel.inverted() @ motion
            q = local.to_quaternion()
            if name in previous and previous[name].dot(q) < 0:
                q.negate()
            previous[name] = q.copy()
            b.rotation_quaternion = q
            if not i:
                b.location = local.translation
                b.keyframe_insert(data_path="location", frame=f, group=name)
            b.keyframe_insert(data_path="rotation_quaternion", frame=f, group=name)
    scene.frame_set(1)
    scene.timeline_markers.new("Target begins", frame=1)
    scene.timeline_markers.new("Last frame", frame=len(frames))
    if focus is not None:
        scene.timeline_markers.new("Key pose", frame=focus+1)
        scene.frame_set(focus+1)
    bpy.ops.object.mode_set(mode="POSE")
    bpy.ops.pose.select_all(action="DESELECT")
    if bpy.context.screen:
        for area in bpy.context.screen.areas:
            if area.type == "VIEW_3D":
                region = area.spaces.active.region_3d
                region.view_location = Vector((0, 0, 1.0))
                region.view_distance = 3.35
                region.view_rotation = Vector((-3.2, -2.2, -.6)).to_track_quat('-Z', 'Y')
                area.spaces.active.shading.color_type = 'MATERIAL'
    bpy.ops.wm.save_as_mainfile(filepath=str(opts.output), compress=True)
    print("Made", opts.output, len(frames), "frames")


def export(opts, rig):
    obj = next((o for o in bpy.context.scene.objects if o.type == "ARMATURE" and o.get("motionbricks_rig") == 1), None)
    if not obj:
        raise ValueError("Open a template made by this exporter")
    names, parents = rig["names"], rig["parents"]
    scene = bpy.context.scene
    if abs(scene.render.fps/scene.render.fps_base-30) > 1e-4 or abs(scene.unit_settings.scale_length-1) > 1e-6:
        raise ValueError("Use 30 fps and metre units")
    if opts.slot and (not opts.credit or not opts.rights):
        raise ValueError("Provide --credit and --rights to update a controller slot")
    first = opts.start if opts.start is not None else scene.frame_start
    last = opts.end if opts.end is not None else scene.frame_end
    if not 0 <= last-first <= 600:
        raise ValueError("Choose 1–601 frames at 30 fps")
    if opts.slot:
        loop = opts.slot.startswith("loop.")
        if (loop and last-first < 4) or (not loop and last-first != 3):
            raise ValueError("Choose four consecutive target frames, or an entire closed loop")
    else:
        full_range = first == scene.frame_start and last == scene.frame_end
        loop = opts.loop if opts.loop is not None else bool(obj.get("motion_loop") and full_range)
    correction = []
    for name in names:
        b = obj.data.bones[name]
        correction.append(b.matrix_local.to_quaternion().inverted() @ Quaternion(b["motionbricks_bind_quaternion"]))
    frames = []
    previous = {}
    for frame in range(first, last+1):
        scene.frame_set(frame)
        evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
        if any(abs(evaluated.matrix_world[i][j]-(i==j)) > 1e-5 for i in range(4) for j in range(4)):
            raise ValueError("Use the Hips bone for travel. Keep armature object transforms at identity.")
        world = [evaluated.pose.bones[n].matrix.copy() for n in names]
        axes = [(m.to_quaternion() @ q).normalized() for m, q in zip(world, correction)]
        pose = []
        for j, m in enumerate(world):
            if any(abs(x-1) > 1e-4 for x in m.to_scale()):
                raise ValueError("Bone scaling is unsupported")
            parent = parents[j]
            q = axes[j] if parent < 0 else axes[parent].inverted() @ axes[j]
            if j in previous and previous[j].dot(q) < 0:
                q.negate()
            previous[j] = q.copy()
            p = m.translation if parent < 0 else axes[parent].inverted() @ (m.translation-world[parent].translation)
            if parent >= 0:
                expected = rig["reference"][j][:3]
                if (p-Vector(expected)).length > .0001:
                    raise ValueError("Unexpected translation on "+names[j]+". Rotate child bones without moving their origins.")
                p = expected
            pose.append([*p, q.x, q.y, q.z, q.w])
        frames.append(pose)
    if loop:
        for a, b in zip(frames[0], frames[-1]):
            if any(abs(x-y) > 1e-4 for x, y in zip(a[:3], b[:3])) or abs(sum(x*y for x, y in zip(a[3:], b[3:]))) < .999999:
                raise ValueError("The final loop frame must match the first pose")
        frames[-1] = frames[0]
    marker = scene.timeline_markers.get("Key pose")
    if opts.slot:
        item = dict(slot=opts.slot, frames=frames)
        if loop and marker:
            if not first <= marker.frame <= last-3:
                raise ValueError("Place the Key pose marker at least three frames before the end")
            item["focus"] = marker.frame-first
        payload = dict(version=1, sample_rate=30, axes=AXES, joint_names=names,
                       credit=opts.credit, rights=opts.rights, clips=[item])
    else:
        title = label(opts.label or obj["starting_target"])
        focus = marker.frame-first if marker and first <= marker.frame <= last else 0
        item = dict(label=title, frames=frames, loop=loop, focus=focus)
        payload = dict(format="motionbricks-1", name=title, fps=30, axes="+X forward, +Y left, +Z up",
                       units="metres", joints=names, parents=parents, clips=[item])
    opts.output.write_text(json.dumps(payload, allow_nan=False, separators=(",", ":"))+"\n", encoding="utf-8")
    print("Exported", opts.slot or title, len(frames), "frames to", opts.output)


def main():
    if not bpy.app.background:
        raise ValueError("Run through the background command in README.md")
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("make", "export"))
    parser.add_argument("--rig", type=Path, default=ROOT.parent / "playground" / "data" / "soma_skeleton.json")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--motion", type=Path, help="Studio JSON or ZIP to edit")
    parser.add_argument("--clip", type=int, default=1, help="Clip number, starting at 1")
    parser.add_argument("--loop", action=argparse.BooleanOptionalAction, help="Override exported Studio loop mode")
    parser.add_argument("--label", help="Exported Studio motion name")
    parser.add_argument("--pack", default="starter")
    parser.add_argument("--target", default="forward Walk")
    parser.add_argument("--slot")
    parser.add_argument("--start", type=int)
    parser.add_argument("--end", type=int)
    parser.add_argument("--credit")
    parser.add_argument("--rights")
    args = parser.parse_args(sys.argv[sys.argv.index("--")+1:])
    args.output = args.output.resolve()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.output.exists():
        raise FileExistsError("Choose a fresh output path")
    if args.output.suffix.lower() != (".blend" if args.action == "make" else ".json"):
        raise ValueError("Use .blend for the template or .json for the performance")
    rig = read(args.rig)
    (make if args.action == "make" else export)(args, rig)


if __name__ == "__main__":
    main()

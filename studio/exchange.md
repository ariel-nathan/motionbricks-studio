# Moving animation between tools

Choose **GLB** when you want to see the motion on the Studio mannequin in another editor. Choose **BVH** for a single skeletal take. Keep a Studio JSON or ZIP copy if you need the precise original joint samples and editing metadata.

| File | Contents | When to use it |
| --- | --- | --- |
| GLB | One skinned mannequin, the 77-joint SOMA rig and up to 64 named animations | Review a collection, edit in a DCC application, or play animations in a glTF engine |
| BVH | One joint hierarchy and one motion, including finger articulation and root travel | Move a take through a motion-capture or retargeting workflow |
| Studio JSON | The original 30 Hz local transforms and motion settings | Keep a lossless copy for Studio |
| Studio ZIP | `motions.glb`, `motions.json` and a manifest | Share the collection as a single file |

## Editing in Blender

1. Set the scene frame rate to **30 fps**. Import a glTF binary or a BVH motion capture file. For BVH, use the default axis settings and a scale of 1.
2. Choose a named animation in the Action Editor. For GLB, the mannequin is a separate mesh. Hide it to inspect the bones.
3. Keep the joint names, hierarchy, proportions and rest pose intact. Animate the hips to move the whole character. Use rotations to pose the other joints.
4. Export glTF as a binary file with animations and Y up, or export one BVH over the intended frame range with **Root Translation Only**. Bake constraints to the joints before exporting. Keep the armature scale at 1.
5. Import the resulting file into Studio. Only the motion comes back. Studio keeps its own mannequin.

An unrelated skeleton needs retargeting onto this rig before import. For a character with different proportions, apply the motion to your destination rig in a retargeting tool.

## Coordinates and timing

- Studio pose arrays contain local transforms in parent order. Each row stores `[x, y, z, qx, qy, qz, qw]`. Translation uses metres. The Studio world is right-handed with **+X forward, +Y left, +Z up**.
- GLB and BVH export in metres with **+Z forward, +X left, +Y up**. A Studio root position of `[x, y, z]` becomes `[y, z, x]`. The converter applies the corresponding root rotation and preserves child bind axes in glTF.
- BVH expresses joint offsets in the rest orientation and uses intrinsic **Z, X, Y** rotations in degrees. Its zero root offset makes position tracks unambiguous. The importer also recognizes matching rest offsets in centimetres and millimetres, Blender's Z-up axes and the Studio axes.
- Frame zero is the first sample. At 30 Hz, **31 samples span 1 second**. A single frame represents a static pose. For a closed loop the last sample repeats the start. GLB records the loop flag in the animation extras. Without that flag Studio checks whether the endpoints coincide.
- Import preserves the endpoints and resamples the duration to the nearest 30 Hz interval. Each motion may span up to **20 seconds** or 601 samples. A collection may contain up to **64 clips and 7,200 samples** in total.

## Import limits

GLB import accepts core glTF 2.0 with one embedded binary buffer and the matching SOMA hierarchy. It reads dense float32 animation channels with linear or stepped interpolation. Use unscaled translation and quaternion rotation nodes. Keep transforms above the skeleton root at identity. Bake cubic curves and disable animation compression before import. The reader ignores meshes, materials and images and never requests external files. The file limit is 64 MiB with up to 4 MiB of JSON metadata.

BVH import accepts one hierarchy with XYZ position channels on the root, three rotation channels per joint in any axis order and a sample rate between 1 and 240 Hz. Non-root offsets must stay fixed. The file limit is 16 MiB. BVH has no standard field for the clip label or loop flag.

## Programmatic use

The same synchronous functions work in Node and the Studio browser. Start in the repository root after installing the playground dependencies.

```js
import {readFileSync, writeFileSync} from 'node:fs'
import {toGLB, fromGLB, toBVH, fromBVH} from './studio/exchange.mjs'

const rig = JSON.parse(readFileSync('playground/data/soma_skeleton.json', 'utf8'))
const clips = fromGLB(rig, readFileSync('motions.glb'))
const take = toBVH(rig, clips[0])
writeFileSync('take.bvh', take)
const imported = fromBVH(rig, take)
writeFileSync('take.glb', toGLB(rig, [imported]))
```

Each clip contains `id`, `label`, `loop` and `frames`. GLB functions use bytes. BVH functions use text.

## Verification

Run `node studio/check-exchange.mjs` for round-trip checks, invalid file tests and independent playback with the Three.js loaders. To verify actual Blender import and export too, run `node studio/check-exchange.mjs --blender` with Blender on your path or add the executable path after the flag. This opens a separate factory-default background process and uses temporary test files.

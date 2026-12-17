# MotionBricks Studio

[Open the editor](https://motionbricks.arielnathan.com/) · [Studio guide](studio/README.md) · [Connect an agent](studio/mcp/README.md) · [Build the website](studio/site/README.md)

Pose a 3D character, blend movements and export animations from your browser. Studio includes a timeline, a 77-joint mannequin, 12 starter motions and a WebGPU port of [NVIDIA MotionBricks](https://github.com/NVlabs/motionbricks).

[![MotionBricks Studio showing the Wave animation, motion library, inspector and timeline](studio/editor.png)](https://motionbricks.arielnathan.com/?motion=wave&frame=18&view=front)

## Try it

Open [Wave](https://motionbricks.arielnathan.com/?motion=wave&frame=18&view=front), select a hand and rotate it. Move the playhead, add a key with **K** and adjust the pose again. Press **Space** to preview the result.

- **Generate** a walk, jog, run or crouch walk. To make a traveling gait or generate a transition with the model, choose **SOMA · WebGPU** in either generation dialog.
- **Direct an agent** through WebMCP or the local MCP server. For a quick demonstration, choose **Agents → Load example → Create motions** in the web editor.
- **Export** a rigged GLB, BVH, JSON or a ZIP motion pack. See [formats and rig compatibility](studio/exchange.md).

The website needs WebGL 2. Editing and procedural generation work without an account or model download. Saves stay in the current browser profile. Export a ZIP to back up your library or move work to another device.

## Run locally

With Node.js 22 or newer, run the following commands.

```sh
git clone https://github.com/ariel-nathan/motionbricks-studio.git
cd motionbricks-studio
npm --prefix playground ci
node studio/build.mjs
node studio/serve.mjs
```

Open [127.0.0.1:3861](http://127.0.0.1:3861/). This edition saves to `studio/local/workspace`. To share the workspace with a desktop MCP client, install the adapter with `npm --prefix studio/mcp ci` and choose **Agents** in the editor.

For the browser-only edition with on-device storage and procedural generation, follow the [static build instructions](studio/site/README.md#build-and-verify).

## Optional WebGPU generation

In the [web editor](https://motionbricks.arielnathan.com/), open **Generate gait** or **Generate transition** and choose **SOMA · WebGPU**. Studio fetches about 310 MiB on first use, caches the verified parts when storage is available and runs inference on your GPU. You can stop and resume a transfer or clear the model cache without losing saved animations. See the [browser guide](studio/site/README.md#generate-motion) for device requirements.

### Local conversion for developers

Only the desktop workspace and self-hosted model builds need a conversion. Use Git LFS and a fresh Python environment at the repository root. The following commands were tested with Python 3.12.

```sh
git clone --no-checkout https://github.com/NVlabs/motionbricks.git motionbricks
git -C motionbricks lfs install --local --skip-smudge
git -C motionbricks checkout 54fc563aeaaf819a753d72cc9fdc6713989cdd43
git -C motionbricks lfs pull --include="motionbricks/assets/onnx/soma/mmm_v6_soma_fp32.onnx"
python -m pip install numpy==2.4.3 onnx==1.23.2 onnxruntime==1.32.0
python web/py/fold.py fp32
python web/py/compile_graph.py web/build/soma_fp32_n1_basic.onnx soma_f16 --wfmt f16
```

This produces `web/model/soma_f16.json` and `web/model/soma_f16.bin` (about 363 MiB together). Restart the local editor or select both files under **Use local files** in the web editor. The web editor reads them locally.

The local [character playground](http://127.0.0.1:3861/playground/) uses the generated starter pack and the converted model. For evaluation with NVIDIA sample clips, see [the separate export script](playground/py/export_pose_library.py). Keep its sample library local.

## Development

```sh
npm --prefix studio ci
npm --prefix studio/mcp ci
npm --prefix studio test
npm --prefix studio run test:mcp
```

The [Studio guide](studio/README.md) covers browser tests, Blender and controller packs. The [website tests](studio/site/README.md#build-and-verify) exercise the actual static bundle.

## License and credits

MotionBricks Studio is an independent project released under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for the JavaScript adaptations, SOMA reference skeleton and third-party credits. The GitHub mark belongs to GitHub.

The optional model is licensed by NVIDIA Corporation under the [NVIDIA Open Model Agreement](studio/site/soma/LICENSE.txt). The web editor serves a [converted copy](studio/site/soma/NOTICE.txt) on demand. The Git repository excludes weights. NVIDIA's [evaluation clips](https://github.com/NVlabs/motionbricks/blob/main/assets/motions/LICENSE.txt) and derived sample library are excluded from both Git and the website.

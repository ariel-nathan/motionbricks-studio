# MotionBricks Studio

[Open the web editor](https://motionbricks.arielnathan.com/) to pose, keyframe, blend and export motions in your browser. It uses on-device storage and supports WebMCP and JSON motion plans. The [site guide](site/README.md) describes browser storage, optional model files and the deployment workflow.

The local edition below shares a filesystem library with desktop MCP clients. Export a Studio ZIP to move work between editions.

## Start

Use Node.js 22 or newer. Run these commands at the repository root.

```sh
npm --prefix playground ci
node studio/build.mjs
node studio/serve.mjs
```

Open [Studio](http://127.0.0.1:3861/) in a WebGL 2 browser. The build step prepares the optional controller playground. Editing, importing and exporting work independently of that step. Use `--port 3870` to run on another loopback port.

For agent control, run `npm --prefix studio/mcp ci`. Select **Agents** to copy the Codex or MCP JSON configuration into your preferred client. The [MCP guide](mcp/README.md) lists the tools, prompts, resources, access boundaries and examples. Try `node studio/mcp/example.mjs --live` with an open tab. It creates two complementary gestures, previews them and writes a ZIP. With no live tab, omit `--live`.

## First motion

1. Choose [Wave](http://127.0.0.1:3861/?motion=wave&frame=37&view=front). Drag to orbit, scroll to zoom or Shift-drag to pan. Use the camera menu to switch between views.
2. Select the head and drag the center of the handle to pose it. Drag an X, Y or Z handle to rotate around one axis, or use the sliders in **Pose**. A single key offsets the entire take. Scrub to another frame and add a second key to animate the change. An empty key returns the edited joints to their original offsets there. Choose a diamond to revisit a key. The two ends of a loop share a single pose.
3. In **Motion**, adjust the speed, intensity, mirror and frame range. Speed changes the take's duration. The playback menu on the timeline changes only your preview. The **Loop** switch closes the clip, while the repeat button just replays it.
4. **Save as** makes a new item in Saved. Choose a single pose to save one frame. To keyframe a still, set a duration and select **Animate pose**. Use **Combine motions** to blend poses and clips into one sequence.
5. **Export** writes the current edit and any additional selected library entries. Use ZIP to get the Studio JSON, the animated model and a manifest together. Drop the ZIP back into Studio to import it.

The library includes 12 original starter loops. Each item uses 77 joints at 30 Hz. Frame numbers start at zero. The last frame of a loop repeats the first. The editor uses metres with +X forward, +Y left and +Z up. Each joint rotates around its own local axes. Explicit pose edits can move a limb through the floor, so check the result in side view.

| Action | Shortcut |
| --- | --- |
| Play or pause, step | Space, left or right arrow |
| Add or remove a pose key | K |
| Undo, redo, save as | Ctrl Z, Ctrl Shift Z, Ctrl S |
| Search, shortcuts | /, ? |
| Inspect a hand, show skeleton, floor grid | H, B, G |
| Focus, reset camera, repeat | F, R, L |

## Files and compatibility

Saved items are written to `studio/local/workspace/motions`. The server reads the project directory specified by `MOTIONBRICKS_HOME` when set. Use the same absolute directory for the MCP client and the editor. Studio listens only on loopback. A connected client can read saved poses and request viewport images. Disable live control in **Agents** to stop that tab from accepting preview and generation commands. A local client with filesystem access still has access to saved clips.

Unsaved edits stay in the tab. Save a copy before refreshing. Saving a clip stores sampled poses, so reloading a saved take starts a fresh layer of edits. Agent exports go to the workspace's `exports` folder. Browser exports go to your downloads.

Studio accepts its own JSON and ZIP format, binary glTF and BVH. Imports need a compatible SOMA joint hierarchy and bone lengths. See [animation interchange](exchange.md) for the coordinate conversion, limits and validation. Individual clips last up to 20 seconds. A pack can hold up to 64 clips and 7,200 frames. Studio exports local skeletal animations and the rigged mannequin in GLB. The editor does not retarget arbitrary character rigs.

## Local motion generation

**Generate transition** joins two specific poses with SOMA. Choose both frames or use the current playhead and the destination's default focus. **Generate gait** provides 11 directional and crouching presets plus pace, foot lift, stance, hip drop, lean and arm swing. Both actions save a new motion.

Generation and the [playground](http://127.0.0.1:3861/playground/) use a Chromium browser with WebGPU and shader F16 support. Install your local conversion at `web/model/soma_f16.json` and `web/model/soma_f16.bin` as described in the [runtime notes](../README.md). The first use reads about 363 MiB of model data from this computer. No model or evaluation recordings are included in a motion pack.

## Controller packs and Blender

A controller pack drives the playground's movement modes and interaction targets. The included jog settings demonstrate replacing a controller target. Use a new name for different inputs.

```sh
node studio/build.mjs --name light --replace studio/examples/jog.json
node studio/serve.mjs --pack light --port 3870
```

To edit a Studio take in Blender, export ZIP and run these commands using Blender on your path. Clip numbers here start at 1. Reopen the resulting JSON in Studio.

```sh
blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python studio/blender-pose.py -- make --motion motions.zip --clip 1 --output take.blend
blender --background --disable-autoexec take.blend --python-exit-code 1 --python studio/blender-pose.py -- export --output edited.json
```

## Verification

```sh
npm --prefix studio ci
npm --prefix studio test
node studio/check-editing.mjs --sweep
node studio/check-mcp.mjs
```

For GPU tests, start Studio with the local model in place. Set `CHROMIUM_PATH` to a compatible Chromium executable or use `npx --prefix studio playwright install chromium`. Set `STUDIO_URL` if using a different local port. MCP checks require the optional adapter dependencies.

```sh
npm --prefix studio run test:browser
node studio/check-inference.cjs --sweep
node studio/check-mcp.mjs --live
```

The editor and MCP tests create isolated workspaces. The playground and inference checks exercise the local model. The Blender bridge has an additional optional test in `node studio/check-data.mjs --blender`.

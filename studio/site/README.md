# MotionBricks Studio on the web

[Open the editor](https://motionbricks.arielnathan.com/) or [start at the wave](https://motionbricks.arielnathan.com/?motion=wave&frame=25&view=front). Use a browser with WebGL 2. You can work without an account or model download.

## Save and exchange

**Save as** stores sampled motion in IndexedDB for this origin and browser profile. Clearing site data removes saved work. If browser storage is unavailable the library says **Tab only** and saves last until the tab closes. Unsaved keyframe edits stay in their tab. Use **Export → ZIP** for a backup or to move work to another browser or the [desktop workspace](../README.md). Open a pack with **Import** or drop it on the editor.

The hosted build serves static assets only. The initial editor loads the rest skeleton and computes the starter clips. Private libraries, agent credentials, evaluation clips and local workspace endpoints stay outside the deployment.

## Generate motion

Generate transition blends two source frames and fits foot contacts. Generate gait builds in-place walk, jog, run or crouch walk cycles with six adjustable controls. These procedural tools work without WebGPU.

For a traveling gait or a model-generated transition, open either generation dialog and choose **SOMA · WebGPU**. The first use transfers about 310 MiB. Once ready, choose one of 11 directional presets or pick the two poses to connect, then choose **Generate and save**. The model serves both tools and any WebMCP client enabled in the same tab.

- Studio checks WebGPU before fetching the model. The adapter needs a storage buffer of at least 380,545,536 bytes plus room for inference. You can always switch back to **Procedural**.
- **Stop loading** or close the dialog to cancel. Click **SOMA · WebGPU** again to resume. When browser storage is available Studio keeps verified parts in Cache Storage and reuses them after a reload. Private browsing, quota limits and eviction can require another transfer.
- **Clear model cache** removes only the downloaded files. Switch to **Procedural** to release the GPU session. **Use local files** accepts a [converted pair](../../README.md#local-conversion-for-developers) and keeps it in this tab. Poses, clips and local files stay on your device.

Studio uses its own [WebGPU runtime](../../web/src/). The [NVIDIA Open Model Agreement](soma/LICENSE.txt) and [model notice](soma/NOTICE.txt) travel with the conversion.

## Agents

Open **Agents → Load example → Create motions** to produce the same two mirrored greetings as the [desktop MCP example](../mcp/example.mjs). The original Wave stays intact. Choose both saved clips in **Export** to download the pair.

- With a compatible browser and agent, turn on **Allow WebMCP in this tab**, then close the dialog. This registers the twelve Studio tools with the browser. The agent can read the library and viewport, create motions, control playback, and trigger downloads. Turn access off or reload to disconnect. The web editor never needs an agent API key.
- With a text assistant, choose **Copy instructions** and paste the instructions alongside your motion brief. The prompt describes the rig and starter clips. Paste the JSON array back into Studio and choose **Create motions**. Plans support up to eight validated `create_pose`, `create_motion` or `compose_motion` actions. They can reference earlier outputs as `take-1`, `take-2` and so on. A failed action cancels the batch.
- For a stdio client such as Codex, run the [local adapter](../mcp/README.md). It operates on the local workspace. Use ZIP for transfer.

## Build and verify

Use Node 22 or newer from the repository root. The public build uses Three.js from the playground and the same validated tool schemas as the desktop MCP adapter.

```sh
npm --prefix playground ci
npm --prefix studio/mcp ci
npm --prefix studio ci
npm --prefix studio/site ci
npm --prefix studio/site run build
npm --prefix studio/site run preview
```

Preview on [127.0.0.1:3876](http://127.0.0.1:3876). The default build in `dist` is model-free and still accepts local files. Use `npm --prefix studio/site test` for isolated Playwright tests. Install Chromium through Playwright or specify its executable with `CHROMIUM_PATH`. `STUDIO_MODEL_DIR` supplies files for the optional file-picker test. `TEST_WEBMCP=1` opts into Chromium's WebMCP feature flag.

### Include on-demand SOMA

Prepare the [pinned conversion](../../README.md#local-conversion-for-developers) in `web/model` or point `STUDIO_SOMA_DIR` at the directory containing both files. From the repository root run the following commands.

```sh
npm --prefix studio/site run build:soma
npm --prefix studio/site run test:soma
npm --prefix studio/site run preview:soma
```

This produces `studio/site/dist-soma`. The packager verifies both source hashes and only reads the named model files. It groups the two bytes of each FP16 word into separate lanes and gzips each 8 MiB block. The browser verifies compressed parts against the SHA-256 hashes pinned in the bundle, reverses the byte shuffle into the mapped GPU buffer and keeps the packed parts for reuse.

The test uses a fresh Chromium profile and a WebGPU adapter. It checks interruption, cache repair, a cache-only restart, the procedural fallback, both generation dialogs and an agent-created gait. Set `STUDIO_SITE_URL` to run the public flow on a deployed site. The live SOMA test transfers the model once and skips simulated failures.

## Publish

The Cloudflare CLI uses [cloudflare.config.ts](cloudflare.config.ts) to publish the assets-only Worker on the custom domain. From this directory with the site's dependencies installed and an authenticated CLI, run the following preflight for the hosted model edition.

```sh
npm run build:soma
npx cf deploy ./dist-soma --dry-run
```

Review the generated Worker configuration and assets under `.cloudflare/output/v1`. Use `npx cf deploy --prebuilt` to publish that exact preflight build. Use `npm run build` and `./dist` for a model-free deployment. For a separate domain, update the deployment config and the canonical URL in [build.mjs](build.mjs) first. A Git push alone does not run the deployment.

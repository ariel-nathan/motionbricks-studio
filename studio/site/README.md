# MotionBricks Studio on the web

[Open the editor](https://motionbricks.arielnathan.com/) or [start at the wave](https://motionbricks.arielnathan.com/?motion=wave&frame=25&view=front). Use a browser with WebGL 2. You can work without an account or model download.

## Save and exchange

**Save as** stores sampled motion in IndexedDB for this origin and browser profile. Clearing site data removes saved work. If browser storage is unavailable the library says **Tab only** and saves last until the tab closes. Unsaved keyframe edits stay in their tab. Use **Export → ZIP** for a backup or to move work to another browser or the [desktop workspace](../README.md). Open a pack with **Import** or drop it on the editor.

The hosted build serves static assets only. The build includes the rest skeleton and code that computes the starter clips. Model files, private libraries, agent credentials, sample recordings and local workspace endpoints stay outside the deployment.

## Generate motion

Generate transition blends two source frames and fits foot contacts. Generate gait builds in-place walk, jog, run or crouch walk cycles with six adjustable controls. These procedural tools work without WebGPU.

For neural generation, use a browser with WebGPU and shader F16. In either generation dialog choose **Choose SOMA files** and select both converted files, `soma_f16.json` and `soma_f16.bin`. See the [runtime notes](../../README.md) for conversion. The browser streams the weights to the local GPU on first use. Selecting files enables the SOMA transition engine and 11 gait presets. Switch back to procedural motion or reload the page to release the files. They are neither uploaded nor stored in the browser library.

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

Preview on [127.0.0.1:3876](http://127.0.0.1:3876). Use `npm --prefix studio/site test` for isolated Playwright tests. Install Chromium through Playwright or specify its executable with `CHROMIUM_PATH`. Set `STUDIO_MODEL_DIR` to the converted files' directory to exercise local GPU inference during tests. `TEST_WEBMCP=1` opts into the Chromium WebMCP feature flag for automated testing. Set `STUDIO_SITE_URL` to test the live site in a clean profile without model files.

## Publish

The Cloudflare CLI uses [cloudflare.config.ts](cloudflare.config.ts) to publish the assets-only Worker on the custom domain. From this directory with the site's dependencies installed and an authenticated CLI, run the following preflight.

```sh
npm run build
npx cf deploy ./dist --dry-run
```

Review the generated Worker configuration and assets under `.cloudflare/output/v1`. Use `npx cf deploy --prebuilt` to publish that exact preflight build. For a separate domain, update the deployment config and the canonical URL in [build.mjs](build.mjs) first. A Git push alone does not run the deployment.

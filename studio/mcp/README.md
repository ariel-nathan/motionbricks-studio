# MotionBricks Studio for agents

The [public editor](https://motionbricks.arielnathan.com/) offers opt-in WebMCP and a JSON motion plan workflow under **Agents**. See [browser agents](../site/README.md#agents). The stdio setup below is for the local edition and uses a separate workspace.

An MCP client can pose a joint, keyframe an action, combine clips and export an animation pack. Open Studio in a browser to let the client control the viewport, see a rendered image or request model-generated motion. The client and the editor use the same local library.

## Connect an agent

Use Node.js 22 or newer. In the repository root, install Three.js and the optional [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk) adapter.

```sh
npm --prefix playground ci
npm --prefix studio/mcp ci
```

Run `node studio/serve.mjs`, open [Studio](http://127.0.0.1:3861/) and choose **Agents**. Select **Codex** or **MCP JSON**, then **Copy configuration**. Paste it into your client's MCP configuration and reconnect. Studio fills in the absolute path and any custom workspace for you.

To work without a browser, configure your client to launch `node` with one argument, the absolute path to `studio/mcp.mjs`. The MCP transport uses standard input and output. Launch Node directly so package manager messages never enter the protocol stream. No API key or browser extension is required by the adapter.

For [Codex](https://developers.openai.com/codex/mcp/), put the following in the appropriate `config.toml` and replace the example path. A longer tool timeout allows the first model load to finish.

```toml
[mcp_servers.motionbricks]
command = "node"
args = ["C:/projects/motionbricks-studio/studio/mcp.mjs"]
tool_timeout_sec = 180
```

For a client that uses an `mcpServers` object, an equivalent configuration is

```json
{
  "mcpServers": {
    "motionbricks": {
      "command": "node",
      "args": ["/path/to/motionbricks-studio/studio/mcp.mjs"]
    }
  }
}
```

Reconnect the client and ask it to call `studio_status` and `list_motions`. If `connected` is false, headless editing and exports still work. The two built-in prompts are `pose_study` and `motion_pack`. Each takes a `brief` string. Clients with resource browsing can read `motionbricks://studio/library`, `motionbricks://studio/rig` and `motionbricks://studio/status`.

## Try it

[Signal](example.mjs) is a small, reproducible MCP client. It gives the wave a short salute, adds a head turn and fingertip motion, mirrors the gesture and exports both takes. Each run adds two new clips to the local library and prints their IDs and ZIP path.

```sh
node studio/mcp/example.mjs
```

To watch it work, open [Studio](http://127.0.0.1:3861/) with live control enabled and add `--live` to the example command. It plays the right-hand greeting first and hands off to the left. Pause at frame 25 to inspect the salute.

For a new motion, try a brief with your agent.

> Create a restrained two-second look-around loop. Keep the feet planted. Give the head a slight lead over the chest. Make a second take at half the intensity. Check the middle and the seam of both. Export them together as a ZIP and tell me where it went.

For live review, enable **Allow live control in this tab** in the **Agents** panel. After the client reports `connected: true`, try this request.

> Preview the new takes in Studio. Pause near the left turn, inspect front and side captures, then play my preferred take with the skeleton hidden.

SOMA generation also needs a compatible WebGPU browser and the local F16 conversion in `web/model/soma_f16.json` and `web/model/soma_f16.bin`. Check `modelFiles` in `studio_status` for file presence. GPU support is checked when the browser loads the model. Generate one motion at a time.

## Tool reference

| Tool | Example arguments |
| --- | --- |
| `studio_status` | `{}` |
| `list_motions` | `{"query":"walk"}` |
| `describe_rig` | `{}` |
| `inspect_motion` | `{"id":"wave","frame":28,"joints":["Head","RightHand"],"jointAxes":true}` |
| `create_pose` | `{"name":"Glance left","base":"idle","rotations":[{"joint":"Head","x":18},{"joint":"Chest","x":6}]}` |
| `create_motion` | `{"name":"Soft wave","base":"wave","speed":0.86,"strength":0.9,"mirror":true}` |
| `compose_motion` | `{"name":"Give directions","segments":[{"id":"wave"},{"id":"point","transition":0.25}]}` |
| `export_pack` | `{"name":"Warmup","ids":["stretch","squat","balance"],"format":"zip"}` |
| `preview_motion` | `{"id":"jump","frame":31,"view":"side","playing":false,"skeleton":true}` |
| `capture_view` | `{}` |
| `generate_transition` | `{"name":"Reach up","from":"idle","fromFrame":0,"to":"reach","toFrame":49}` |
| `generate_gait` | `{"name":"Easy walk","preset":"gait_forward_walk","values":[90,100,1,1,0,95]}` |

Use returned `id` values for further edits. Labels can repeat. Every creation saves a new item. A tool error returns `isError` and a message. Successful calls return structured JSON and a text fallback. The capture tool sends its PNG in an MCP image block.

### Animate with offsets

Give `create_motion` an existing pose or clip ID as `base`. These arguments add a left and right turn over a gentle idle.

```json
{
  "name": "Look around",
  "base": "idle",
  "duration": 2,
  "loop": true,
  "keyframes": [
    {"frame": 0},
    {"frame": 14, "rotations": [{"joint": "Head", "x": 22}]},
    {"frame": 17, "rotations": [{"joint": "Chest", "x": 7}]},
    {"frame": 36, "rotations": [{"joint": "Head", "x": -16}]},
    {"frame": 39, "rotations": [{"joint": "Chest", "x": -5}]},
    {"frame": 54}
  ]
}
```

- All frame numbers start at zero at 30 fps. Two seconds spans frames 0 through 60. Loop endpoints share one pose. A clip can last up to 20 seconds.
- `duration` overrides `speed`. Keys use frames on the resulting timeline. A joint with one key holds its offset throughout. Each missing joint interpolates independently. A key containing only `frame` clears all offsets there.
- Rotation offsets are degrees in the joint's local axes, post-multiplied in XYZ order. On the idle rig, the head turns around local X and nods around local Z. Use `inspect_motion` to compare local and world transforms, both stored as `[x,y,z,qx,qy,qz,qw]`. Root translation offsets use metres with +X forward, +Y left and +Z up.
- Set `jointAxes` to true to see which way each local rotation axis points in the selected frame. If `worldAxes.x` is close to `[0,0,1]`, positive local X turns a forward-facing character to its left. At a later frame the parent joints may have moved, so recheck before a large edit.
- Sequence trims include both endpoints. Incoming transitions default to 0.3 seconds. Set `transition` to 0 for a cut. For a loop, the first segment controls the return.
- `generate_transition` uses the focus frame for a loop when available and otherwise goes from the last source frame to the first destination frame. Set both frame arguments to choose exact endpoints. `generate_gait` accepts six integer controls in order of pace, foot lift, stance, hip drop, lean and arm swing. Read `describe_rig` for units, limits and presets.

## Workspace and exports

Both processes default to `studio/local/workspace`. To isolate projects, set `MOTIONBRICKS_HOME` to the same absolute directory in the client's server environment and the shell that runs Studio. Tools accept motion IDs and names. They do not accept filesystem paths. `export_pack` returns a new path inside the workspace's `exports` directory.

A ZIP includes a manifest, an animated GLB and Studio JSON. You can also export `glb`, `json` or a single motion as `bvh`. Choose 1–64 distinct IDs with at most 7,200 frames combined. Capture shares only the Studio viewport. Workspace metadata, poses and images returned through MCP are visible to the connected agent. Use a trusted client and a separate workspace for private material.

## Verify

Run `node studio/check-mcp.mjs` to start a real SDK client in a fresh temporary workspace. It checks discovery, prompts, resources, rejection of invalid inputs, edits, composition and all four file formats.

For the live check, install the optional browser dependencies with `npm --prefix studio ci` and follow the [Studio guide](../README.md) for Chromium and local model setup. Run `node studio/check-mcp.mjs --live`. This also starts an isolated browser and local server, captures two views, generates a transition and a gait, then exports the generated clips. Set `CHROMIUM_PATH` to use a specific Chromium executable.

import {z} from 'zod'
// CSP on the public site forbids runtime code generation. Disable Zod's
// compiler probe before constructing any schemas in a browser.
if(typeof document!=='undefined')z.config({jitless:true})
export const schemaFor=tool=>z.toJSONSchema(tool.inputSchema,{target:'draft-7',io:'input'})
import {gaitPresets, gaitControls} from '../original-targets.js'

const name = z.string().min(1).max(64).regex(/^[^/\\\x00-\x1f\x7f]+$/).refine(s => s.trim().length > 0, 'Use a descriptive name')
  .describe('A new display name, 1–64 characters without slashes.')
const id = z.string().max(128).regex(/^[a-z][a-z0-9-]*$/).describe('Exact motion ID returned by list_motions or a creation tool.')
const frame = z.number().int().min(0).max(600).describe('Zero-based frame at 30 fps.')
const joint = z.string().max(64).regex(/^[A-Za-z][A-Za-z0-9_]*$/).describe('Case-sensitive rig joint from describe_rig, e.g. Head or LeftHand.')
const angle = z.number().min(-180).max(180).optional()
const rotation = z.strictObject({joint, x: angle, y: angle, z: angle})
  .refine(r => [r.x, r.y, r.z].some(n => n !== undefined), 'Set x, y or z in degrees')
const rotations = z.array(rotation).min(1).max(77)
  .refine(a => new Set(a.map(r => r.joint)).size === a.length, 'Use one rotation per joint at each frame')
  .describe('XYZ Euler offsets in degrees, post-multiplied in joint-local space. Missing axes are zero.')
const root = z.array(z.number().min(-2).max(2)).length(3)
  .describe('Root displacement [x,y,z] in metres. Positive X forward, Y left, Z up.')
const offsets = {rotations: rotations.optional(), root: root.optional()}
const keyframe = z.strictObject({frame, ...offsets})
const segment = z.strictObject({
  id, from: frame.optional(), to: frame.optional(),
  transition: z.number().min(0).max(2).optional()
    .describe('Ease into this segment in seconds (default 0.3, zero cuts). First applies to the loop seam.')
}).refine(s => s.to === undefined || s.from === undefined || s.to >= s.from, 'Use an inclusive range with to >= from')
const gaitValues = z.array(z.number().int()).length(gaitControls.length)
  .refine(a => gaitControls.every(({min, max}, i) => a[i] >= min && a[i] <= max), 'Control out of range. Read describe_rig for gait limits.')
  .describe('Supply integers for ' + gaitControls.map(c => c.label + ' ' + c.min + '–' + c.max + c.unit).join(', ') + '. Default [100,100,0,0,0,100].')

const read = {readOnlyHint: true, openWorldHint: false}
const create = {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false}

export const tools = {
  studio_status: {
    title: 'Check Studio connection',
    description: 'Check the local workspace and whether a live Studio tab is connected. The editing and export tools also work offline.',
    inputSchema: z.strictObject({}), annotations: read
  },
  list_motions: {
    title: 'Find motions and poses',
    description: 'Find starter motions and saved work in this workspace. Use the exact IDs returned here in subsequent calls.',
    inputSchema: z.strictObject({query: z.string().max(128).optional()}), annotations: read
  },
  inspect_motion: {
    title: 'Inspect a frame',
    description: 'Read local and world pose transforms at one frame. Use joints to focus on a few bones. Enable jointAxes to pick the local axis and sign before rotating a joint.',
    inputSchema: z.strictObject({
      id, frame: frame.optional(), joints: z.array(joint).min(1).max(77).optional(),
      jointAxes: z.boolean().optional().describe('Include worldAxes for each joint. Vectors point along local X, Y and Z in world space. Positive rotations follow the right-hand rule.')
    }), annotations: read
  },
  describe_rig: {
    title: 'Read rig and gait controls',
    description: 'Look up the joint hierarchy, coordinate system, available gait presets and control ranges before editing.',
    inputSchema: z.strictObject({}), annotations: read
  },
  create_pose: {
    title: 'Pose the rig',
    description: 'Save a new pose from a source frame (default idle frame 0) with optional local joint rotations and root offset. Leaves the source intact.',
    inputSchema: z.strictObject({name, base: id.optional(), frame: frame.optional(), ...offsets}), annotations: create
  },
  create_motion: {
    title: 'Animate or vary a motion',
    description: 'Save a new clip from any pose or motion. Combine retiming, mirroring and keyed offsets. Maximum 20 seconds. Use duration to animate a single pose.',
    inputSchema: z.strictObject({
      name, base: id,
      speed: z.number().min(.25).max(3).optional().describe('Playback multiplier. 2 doubles speed.'),
      strength: z.number().min(0).max(1.5).optional().describe('Motion amplitude multiplier. 1 preserves the original.'),
      mirror: z.boolean().optional(), loop: z.boolean().optional(),
      duration: z.number().min(.1).max(20).optional().describe('Seconds on the output timeline. Overrides speed.'),
      keyframes: z.array(keyframe).min(1).max(128)
        .refine(a => new Set(a.map(k => k.frame)).size === a.length, 'Combine edits for the same frame')
        .optional().describe('Output frames, 30 fps. Joints interpolate independently. A single key holds. Use {frame:n} to reset all offsets. For loops frame 0 and the end coincide.')
    }), annotations: create
  },
  compose_motion: {
    title: 'Join motion segments',
    description: 'Save an ordered sequence with eased transitions. Source trims include both ends. Keep the combined sequence within 20 seconds, including transitions.',
    inputSchema: z.strictObject({name, segments: z.array(segment).min(1).max(32), loop: z.boolean().optional()}),
    annotations: create
  },
  export_pack: {
    title: 'Export a motion pack',
    description: 'Save up to 64 motions or 7200 total frames in the local workspace and return the path. Default ZIP includes a manifest, animated GLB and Studio JSON. BVH takes a single ID.',
    inputSchema: z.strictObject({
      name, ids: z.array(id).min(1).max(64).refine(a => new Set(a).size === a.length, 'List each motion ID once'),
      format: z.enum(['zip', 'glb', 'bvh', 'json']).optional()
    }).refine(o => o.format !== 'bvh' || o.ids.length === 1, 'BVH accepts a single motion ID'),
    annotations: create
  },
  preview_motion: {
    title: 'Show a motion in Studio',
    description: 'Control the active Studio tab. Set playing to false with a frame to inspect a still. Follow with capture_view to see the result.',
    inputSchema: z.strictObject({
      id, frame: frame.optional(), playing: z.boolean().optional(),
      view: z.enum(['front', 'side', 'back', 'perspective']).optional(), skeleton: z.boolean().optional()
    }), annotations: create
  },
  capture_view: {
    title: 'Capture the Studio viewport',
    description: 'Return the current 3D viewport as a PNG image. Requires a connected Studio tab. Use this to inspect silhouettes and contacts.',
    inputSchema: z.strictObject({}), annotations: read
  },
  generate_transition: {
    title: 'Generate a transition with SOMA',
    description: 'Synthesize and save a transition between source frames using a connected Studio tab, WebGPU and local SOMA model. Loops default to the focus frame. Select explicit frames for exact endpoints.',
    inputSchema: z.strictObject({name, from: id, to: id, fromFrame: frame.optional(), toFrame: frame.optional()}), annotations: create
  },
  generate_gait: {
    title: 'Generate locomotion with SOMA',
    description: 'Generate and save a gait with the connected Studio tab, WebGPU and local SOMA model. Read describe_rig for presets. Omit values for the default stride.',
    inputSchema: z.strictObject({name, preset: z.enum(gaitPresets.map(p => p.id)), values: gaitValues.optional()}),
    annotations: create
  }
}

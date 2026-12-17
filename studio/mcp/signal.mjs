// Fold the first part of the wave into a brief salute. The new keys
// counter the base arm swing while the fingertips hover by the temple.
// Each row is a frame, three local Z angles in degrees, and optional
// forearm Y correction to keep the hand close while the head nods.
const salute = [
  [ 7, 0,  4,  0],     [13, 6, 21, 12,  3],
  [17, 8, 33, 32,  7], [19, 8, 37, 34,  7],
  [21, 8, 41, 40, 11], [22, 8, 41, 42, 11],
  [24, 8, 32, 39,  7], [26, 8, 21, 29,  1],
  [28, 8, 16, 20, -1], [29, 8, 16, 17, -1],
  [32, 7, 14, 10],     [36, 4,  0, -5],
  [38, 4, -4, -4],     [45, 2,  2,  0],
  [53, 0,  1, -1],     [59,-2,  6,  6], [66,-3, 3, 2]
]
const keys = new Map()
function turn(frame, joint, x = 0, y = 0, z = 0) {
  if (!keys.has(frame)) keys.set(frame, [])
  keys.get(frame).push({joint, x, y, z})
}
for (const [frame, arm, forearm, wrist, tilt = 0] of salute) {
  turn(frame, 'RightArm', 0, 0, arm)
  turn(frame, 'RightForeArm', 0, tilt, forearm)
  turn(frame, 'RightHand', 0, 0, wrist)
}

// Lead with a glance. Let the fingers fan out just after the elbow.
for (const [frame, x, y, z] of [[6,-4,-1,-2],[17,-11,-2,1],[24,-9,-1,4],[36,-5,2,-3],[51,-6,0,0],[69,0,0,0]]) {
  turn(frame, 'Head', x, y, z)
}
for (const [frame, amount] of [[25,0],[36,1],[45,.6],[53,.8],[66,0]]) {
  turn(frame, 'RightHandIndex2', 0, 0, 4 * amount)
  turn(frame, 'RightHandRing2', 0, 0, -2 * amount)
  turn(frame, 'RightHandPinky2', 0, 0, -6 * amount)
}
const keyframes = [{frame: 0}, ...Array.from(keys, ([frame, rotations]) => ({frame, rotations})), {frame: 75}]
keyframes.sort((a, b) => a.frame - b.frame)

export const signal={name:'Signal right',base:'wave',keyframes,loop:true}

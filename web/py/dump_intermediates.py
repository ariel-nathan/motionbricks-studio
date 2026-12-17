"""Run ONNX Runtime CPU on the folded batch-1 graph with every intermediate tensor exposed as an output, for the
encoded inputs of one reference case, and write them for the browser runtime's node-by-node check:
  build/dbg_<case>.json  {name: [byte offset, element count, 'f32'|'i32']}   build/dbg_<case>.bin (little endian)
usage: python dump_intermediates.py <folded.onnx> <ref.json> <case> [gen]"""
import json
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort

src, refp, case = sys.argv[1], sys.argv[2], sys.argv[3]
gen = int(sys.argv[4]) if len(sys.argv) > 4 else 0
OUT = Path(__file__).resolve().parents[1] / "build"
m = onnx.load(src)
m = onnx.shape_inference.infer_shapes(m)
outs = {o.name for o in m.graph.output}
for v in m.graph.value_info:
    if v.name not in outs:
        m.graph.output.append(v)
tmp = OUT / "dbg_model.onnx"
onnx.save(m, str(tmp), save_as_external_data=True, location="dbg_model.onnx.data", all_tensors_to_one_file=True)
so = ort.SessionOptions()
so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
sess = ort.InferenceSession(str(tmp), so, providers=["CPUExecutionProvider"])
ref = json.loads(Path(refp).read_text())
c = next(x for x in ref["cases"] if x["name"] == case)
inp = c["gens"][gen]["ort"]["inputs"]
feeds = {}
for i in sess.get_inputs():
    a = np.array(inp[i.name])[None]
    feeds[i.name] = a.astype(np.int32 if "int32" in i.type else np.float32)
names = [o.name for o in sess.get_outputs()]
res = sess.run(names, feeds)
index, blob = {}, bytearray()
for n, a in zip(names, res):
    a = np.asarray(a)
    if a.dtype == np.bool_ or a.dtype.kind in "iu":
        b, t = a.astype(np.int32), "i32"
    else:
        b, t = a.astype(np.float32), "f32"
    index[n] = [len(blob), int(b.size), t]
    blob += b.tobytes()
(OUT / f"dbg_{case}.json").write_text(json.dumps(index))
(OUT / f"dbg_{case}.bin").write_bytes(bytes(blob))
print(len(index), "tensors", len(blob), "bytes")

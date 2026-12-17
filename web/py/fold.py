"""Fix the batch size to 1 and constant-fold the SOMA ONNX graph with ONNX Runtime's BASIC level
(standard ops only), then report the op histogram and which shapes stay dynamic.

usage: python fold.py fp32|fp16
"""
import collections
import sys
from pathlib import Path

import onnx
import onnxruntime as ort

prec = sys.argv[1] if len(sys.argv) > 1 else "fp32"
SRC = Path(__file__).resolve().parents[2] / "motionbricks/motionbricks/assets/onnx/soma" / f"mmm_v6_soma_{prec}.onnx"
OUT = Path(__file__).resolve().parents[1] / "build"
OUT.mkdir(exist_ok=True)

m = onnx.load(str(SRC))
for v in list(m.graph.input) + list(m.graph.output):
    d = v.type.tensor_type.shape.dim
    if d and d[0].dim_param:
        d[0].ClearField("dim_param")
        d[0].dim_value = 1
n1 = OUT / f"soma_{prec}_n1.onnx"
onnx.save(m, str(n1), save_as_external_data=True, location=n1.name + ".data", all_tensors_to_one_file=True)

so = ort.SessionOptions()
so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
folded = OUT / f"soma_{prec}_n1_basic.onnx"
so.optimized_model_filepath = str(folded)
so.add_session_config_entry("session.optimized_model_external_initializers_file_name", folded.name + ".data")
so.add_session_config_entry("session.optimized_model_external_initializers_min_size_in_bytes", "1024")
ort.InferenceSession(str(n1), so, providers=["CPUExecutionProvider"])

f = onnx.load(str(folded), load_external_data=False)
ops = collections.Counter(n.op_type for n in f.graph.node)
print("nodes before", len(m.graph.node), "after", len(f.graph.node))
print(dict(sorted(ops.items(), key=lambda x: -x[1])))
f2 = onnx.shape_inference.infer_shapes(f)
dyn = 0
for vi in f2.graph.value_info:
    dims = vi.type.tensor_type.shape.dim
    if any(not d.HasField("dim_value") for d in dims):
        dyn += 1
print("value_info", len(f2.graph.value_info), "with non-static dims", dyn)

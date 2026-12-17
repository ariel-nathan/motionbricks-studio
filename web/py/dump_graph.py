"""Write a readable listing of a (folded, N=1) ONNX graph: one line per node with op, attributes, input/output
names and static shapes/dtypes. usage: python dump_graph.py model.onnx out.txt"""
import sys

import onnx
from onnx import helper, numpy_helper

m = onnx.load(sys.argv[1], load_external_data=False)
m = onnx.shape_inference.infer_shapes(m)
g = m.graph
info = {}
for v in list(g.input) + list(g.value_info) + list(g.output):
    t = v.type.tensor_type
    info[v.name] = (onnx.TensorProto.DataType.Name(t.elem_type), [d.dim_value for d in t.shape.dim])
for t in g.initializer:
    info[t.name] = ("INIT:" + onnx.TensorProto.DataType.Name(t.data_type), list(t.dims))
with open(sys.argv[2], "w") as f:
    for i, n in enumerate(g.node):
        attrs = {a.name: helper.get_attribute_value(a) for a in n.attribute}
        for k, v in list(attrs.items()):
            if isinstance(v, onnx.TensorProto):
                arr = numpy_helper.to_array(v)
                attrs[k] = arr.tolist() if arr.size <= 8 else f"tensor{list(arr.shape)}"
            elif isinstance(v, bytes):
                attrs[k] = v.decode()
        ins = ", ".join(f"{x}{info.get(x, ('?', '?'))}" for x in n.input)
        outs = ", ".join(f"{x}{info.get(x, ('?', '?'))}" for x in n.output)
        f.write(f"{i:5d} {n.op_type:18s} {n.name}  {attrs}\n        in: {ins}\n        out: {outs}\n")
print("nodes", len(g.node))

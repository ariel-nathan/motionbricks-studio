"""Compile a folded, batch-1 MotionBricks ONNX graph into the browser runtime's format.

  model/<name>.json : values (shape, dtype, storage), nodes (op, inputs, outputs, attributes), weight table
  model/<name>.bin  : all initializers, each 256-byte aligned (GPU storage-buffer offset alignment)

All tensors are stored as 32-bit words on the GPU: FLOAT -> f32, INT64/INT32/BOOL -> i32 (values are range-checked),
FLOAT16 -> f16 when the graph has them. Reshape/Squeeze/Unsqueeze/Flatten/Identity become views (no kernel).
Weight formats for the big matrix weights (Gemm/MatMul B, Conv W) can be re-encoded:
  --wfmt f32 | f16 | q8   (q8 = int8 with one f32 scale per output column / output channel, symmetric)

usage: python compile_graph.py <folded.onnx> <out_name> [--wfmt f32]
"""
import argparse
import json
from pathlib import Path

import numpy as np
import onnx
from onnx import helper, numpy_helper, TensorProto as T

ap = argparse.ArgumentParser()
ap.add_argument("onnx")
ap.add_argument("name")
ap.add_argument("--wfmt", default="f32", choices=["f32", "f16", "q8"])
ap.add_argument("--min-q", type=int, default=65536, help="re-encode only weights with at least this many elements")
args = ap.parse_args()

OUT = Path(__file__).resolve().parents[1] / "model"
OUT.mkdir(exist_ok=True)
m = onnx.load(args.onnx)
m = onnx.shape_inference.infer_shapes(m, strict_mode=True)
g = m.graph

DT = {T.FLOAT: "f32", T.INT64: "i32", T.INT32: "i32", T.BOOL: "i32", T.FLOAT16: "f16"}
VIEW_OPS = {"Reshape", "Squeeze", "Unsqueeze", "Flatten", "Identity"}

values, vid = [], {}


def add_value(name, shape, dtype, **kw):
    vid[name] = len(values)
    values.append({"n": name, "s": [int(x) for x in shape], "t": dtype, **kw})
    return vid[name]


inits = {t.name: t for t in g.initializer}
for v in list(g.input) + list(g.value_info) + list(g.output):
    if v.name in inits or v.name in vid:
        continue
    tt = v.type.tensor_type
    shape = [d.dim_value for d in tt.shape.dim]
    assert all(d.HasField("dim_value") for d in tt.shape.dim), v.name
    add_value(v.name, shape, DT[tt.elem_type])

# which initializers feed the weight slot of a matrix op (candidates for re-encoding)
weight_role = {}
for n in g.node:
    if n.op_type == "Gemm":
        a = {x.name: helper.get_attribute_value(x) for x in n.attribute}
        assert a.get("transA", 0) == 0
        if n.input[1] in inits:
            weight_role[n.input[1]] = ("gemm", a.get("transB", 0))
    elif n.op_type == "MatMul" and n.input[1] in inits and len(inits[n.input[1]].dims) == 2:
        weight_role[n.input[1]] = ("matmul", 0)
    elif n.op_type == "Conv" and n.input[1] in inits and len(inits[n.input[1]].dims) == 3:
        weight_role[n.input[1]] = ("conv", 0)
# weights used ONLY as a 2-D Gemm/MatMul B or Conv1d W are stored canonically as [K, N] row-major (entry "kn": 1),
# the layout the skinny-GEMM kernel streams with coalesced vec4 loads; Conv W [Cout, Cin, k] -> [Cin*k, Cout].
consumers = {}
for n in g.node:
    for x in n.input:
        consumers[x] = consumers.get(x, 0) + 1
weight_role = {k: v for k, v in weight_role.items() if consumers[k] == 1}

blob = bytearray()
stats = {"f32": 0, "f16": 0, "q8": 0, "i32": 0}


def append(b):
    global blob
    off = len(blob)
    blob += b
    blob += b"\0" * ((-len(blob)) % 256)
    return off


for name, t in inits.items():
    arr = numpy_helper.to_array(t)
    dt = DT[t.data_type]
    entry = {}
    if dt == "i32":
        a64 = arr.astype(np.int64)
        # INT64 extremes only appear as open Slice ends; saturate them to the i32 range
        big = np.abs(a64) >= 2 ** 31
        assert not big.any() or a64.size <= 4, (name, a64)
        a = np.clip(a64, -2 ** 31 + 1, 2 ** 31 - 1).astype(np.int32)
        if a.size <= 64:
            entry["v"] = a.reshape(-1).tolist()
        entry["o"] = append(a.tobytes())
        stats["i32"] += a.nbytes
    elif dt == "f16":
        a = arr.astype(np.float16)
        if a.size <= 64 and np.isfinite(a).all():
            entry["v"] = a.astype(np.float32).reshape(-1).tolist()
        entry["o"] = append(a.tobytes())
        stats["f16"] += a.nbytes
    else:
        a = arr.astype(np.float32)
        if a.size <= 64 and np.isfinite(a).all():
            entry["v"] = a.reshape(-1).tolist()
        role = weight_role.get(name)
        if role:
            kind, transB = role
            if kind == "conv":
                kn = a.reshape(a.shape[0], -1).T          # [Cin*k, Cout]
            elif transB:
                kn = a.T                                  # [N, K] -> [K, N]
            else:
                kn = a                                    # [K, N]
            kn = np.ascontiguousarray(kn)
            entry["kn"] = 1
            enc = args.wfmt if (a.size >= args.min_q and kn.shape[1] % 4 == 0) else "f32"
            if enc == "f16":
                entry["o"] = append(kn.astype(np.float16).tobytes())
                entry["f"] = "f16"
                stats["f16"] += kn.size * 2
            elif enc == "q8":
                scale = np.abs(kn).max(axis=0) / 127.0    # one scale per output column
                q = np.clip(np.round(kn / np.where(scale == 0, 1, scale)[None, :]), -127, 127).astype(np.int8)
                entry["o"] = append(q.tobytes())
                entry["so"] = append(scale.astype(np.float32).tobytes())
                entry["f"] = "q8"
                stats["q8"] += q.size + scale.size * 4
            else:
                entry["o"] = append(kn.tobytes())
                stats["f32"] += kn.nbytes
        else:
            entry["o"] = append(a.tobytes())
            stats["f32"] += a.nbytes
    add_value(name, list(arr.shape), dt, c=entry)

for n in g.node:
    for o in n.output:
        assert o in vid, f"no shape for {o}"


def attr_json(a):
    v = helper.get_attribute_value(a)
    if isinstance(v, bytes):
        return v.decode()
    if isinstance(v, onnx.TensorProto):
        return numpy_helper.to_array(v).reshape(-1).tolist()
    if isinstance(v, (list, tuple)):
        return [x.decode() if isinstance(x, bytes) else x for x in v]
    return v


nodes = []
for n in g.node:
    nd = {"op": n.op_type, "name": n.name, "i": [vid[x] if x else -1 for x in n.input], "o": [vid[x] for x in n.output]}
    at = {a.name: attr_json(a) for a in n.attribute}
    if at:
        nd["a"] = at
    if n.op_type in VIEW_OPS:
        nd["view"] = 1
    nodes.append(nd)

graph = {
    "inputs": [vid[v.name] for v in g.input if v.name not in inits],
    "outputs": [vid[v.name] for v in g.output],
    "values": values, "nodes": nodes, "weight_bytes": len(blob), "wfmt": args.wfmt,
}
(OUT / f"{args.name}.json").write_text(json.dumps(graph, separators=(",", ":"), allow_nan=False))
(OUT / f"{args.name}.bin").write_bytes(bytes(blob))
print(f"{args.name}: {len(nodes)} nodes ({sum(1 for x in nodes if x.get('view'))} views), {len(values)} values, "
      f"weights {len(blob) / 2**20:.1f} MiB", {k: round(v / 2**20, 1) for k, v in stats.items()})

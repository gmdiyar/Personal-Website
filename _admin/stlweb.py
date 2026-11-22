"""
Turn an .stl model into a compact, ready-to-draw web version (.web.bin).

    python _admin/stlweb.py assets/uploads/model.stl     (one file)
    python _admin/stlweb.py                              (every .stl in assets/uploads)

The admin server runs this automatically after each .stl upload and on start.
The site's 3D viewer loads the .web.bin when it exists, and the .stl when not.

What it does, so phones don't have to:
  * welds the triangle corners that share a point, so each point is stored once;
  * works out smooth shading, keeping a hard edge wherever two faces meet at
    more than 45 degrees (plinth corners, chisel cuts);
  * stores positions as 16-bit numbers inside the model's bounding box
    (finer than 1/65000 of its size: no visible loss) and normals as 8-bit.

File layout (little-endian):
  'SWB1' | u32 vertexCount | u32 indexCount | f32[3] min | f32[3] step |
  u16[3*vertexCount] positions (padded to 4 bytes) |
  i8[3*vertexCount] normals (padded to 4 bytes) | u32[indexCount] indices
A point is min + position * step.

Needs numpy.
"""

import os
import re
import struct
import sys

import numpy as np

CREASE_DEGREES = 45.0


def read_stl(path):
    data = open(path, "rb").read()
    if len(data) >= 84:
        n = struct.unpack_from("<I", data, 80)[0]
        if 84 + 50 * n == len(data):
            rec = np.frombuffer(data, dtype=np.dtype([("n", "<f4", 3), ("v", "<f4", 9), ("a", "<u2")]), count=n, offset=84)
            return rec["v"].reshape(-1, 3).astype(np.float64)
    text = data.decode("latin-1")
    nums = re.findall(r"vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)", text)
    if not nums:
        raise ValueError("not an STL file")
    return np.array(nums, dtype=np.float64)


def convert(stl_path, out_path=None):
    out_path = out_path or re.sub(r"\.stl$", "", stl_path, flags=re.I) + ".web.bin"
    pts = read_stl(stl_path)                                   # (3T, 3) triangle corners
    if len(pts) % 3:
        pts = pts[: len(pts) - len(pts) % 3]

    lo = pts.min(axis=0)
    size = pts.max(axis=0) - lo
    size[size == 0] = 1.0
    step = size / 65535.0
    q = np.rint((pts - lo) / step).astype(np.uint64)           # quantised corners

    # weld identical quantised points
    keys = (q[:, 0] << np.uint64(32)) | (q[:, 1] << np.uint64(16)) | q[:, 2]
    ukeys, inv = np.unique(keys, return_inverse=True)
    inv = inv.reshape(-1)
    nu = len(ukeys)

    # area-weighted face normals, summed onto the welded points
    tri = pts.reshape(-1, 3, 3)
    face = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    face_rep = np.repeat(face, 3, axis=0)
    acc = np.stack([np.bincount(inv, weights=face_rep[:, k], minlength=nu) for k in range(3)], axis=1)
    smooth = acc / np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-20)
    face_unit = face_rep / np.maximum(np.linalg.norm(face_rep, axis=1, keepdims=True), 1e-20)

    # corners on a sharp edge keep their own face normal
    crease = np.einsum("ij,ij->i", smooth[inv], face_unit) < np.cos(np.radians(CREASE_DEGREES))
    nc = int(crease.sum())
    index = inv.astype(np.uint32)
    index[crease] = np.arange(nu, nu + nc, dtype=np.uint32)

    uq = np.stack([(ukeys >> np.uint64(32)) & np.uint64(0xFFFF), (ukeys >> np.uint64(16)) & np.uint64(0xFFFF), ukeys & np.uint64(0xFFFF)], axis=1)
    positions = np.concatenate([uq, q[crease]]).astype("<u2")
    normals = np.concatenate([smooth, face_unit[crease]])
    normals = np.clip(np.rint(normals * 127), -127, 127).astype("i1")

    vc, ic = len(positions), len(index)
    pad = lambda b: b + b"\0" * (-len(b) % 4)
    blob = (
        b"SWB1" + struct.pack("<II", vc, ic) + struct.pack("<3f", *lo) + struct.pack("<3f", *step)
        + pad(positions.tobytes()) + pad(normals.tobytes()) + index.astype("<u4").tobytes()
    )
    tmp = out_path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(blob)
    os.replace(tmp, out_path)
    return {"out": out_path, "triangles": ic // 3, "vertices": vc, "bytes": len(blob), "source_bytes": os.path.getsize(stl_path)}


def convert_missing(folder):
    done = []
    if not os.path.isdir(folder):
        return done
    for fn in os.listdir(folder):
        if fn.lower().endswith(".stl"):
            src = os.path.join(folder, fn)
            out = re.sub(r"\.stl$", "", src, flags=re.I) + ".web.bin"
            if not os.path.exists(out) or os.path.getmtime(out) < os.path.getmtime(src):
                done.append(convert(src, out))
    return done


if __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    targets = sys.argv[1:]
    results = [convert(t) for t in targets] if targets else convert_missing(os.path.join(os.path.dirname(here), "assets", "uploads"))
    for r in results:
        print(f"{os.path.basename(r['out'])}: {r['triangles']:,} triangles, {r['source_bytes'] / 1e6:.1f} MB -> {r['bytes'] / 1e6:.1f} MB")
    if not results:
        print("Nothing to convert.")

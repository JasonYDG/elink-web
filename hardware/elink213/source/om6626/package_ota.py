"""Bundle the two ELINK213 applications without altering the classic image."""
import argparse
import base64
import hashlib
import json
import struct
from pathlib import Path

def om_firmware_id(version, classic_id, model="ZKC21V"):
    return hashlib.sha256(f"{model}/OM6626/{version}/{classic_id}".encode("ascii")).hexdigest()[:8]

def package(classic,om,zkc21b=None):
    old=json.loads(classic.read_text(encoding="utf-8"))
    raw=base64.b64decode(old["application"],validate=True)
    if old["board"]!="da14585-5pad-bwr-250x122" or old["format"]!="elink-update-1" or hashlib.sha256(raw).hexdigest()!=old["sha256"]:
        raise ValueError("Invalid DA14585 update")
    if raw[0xe2f0:0xe2f4].hex()!=old["firmware_id"] or struct.unpack_from("<I",raw,4)[0]!=0x07fc0111:
        raise ValueError("Invalid DA14585 release identity")
    images=[old]
    targets=[(om,"ZKC21V","ssd1680",b"EL213OM1ZK21")]
    if zkc21b:
        targets.append((zkc21b,"ZKC21B","jd79651",b"EL213OM1ZK2B"))
    for path,model,driver,tag in targets:
        image=path.read_bytes()
        fid=old["firmware_id"] if old["version"]=="1.5.48" else om_firmware_id(old["version"],old["firmware_id"],model)
        if len(image)>0x26000 or image.count(tag+bytes.fromhex(fid))!=1 or struct.unpack_from("<II",image,36)!=(0x404000,0x46533252) or struct.unpack_from("<I",image,52)[0]!=0x6626a100:
            raise ValueError(f"{model} image does not match this release")
        images.append({"format":"elink-update-1","board":f"om6626-{model.lower()}-{driver}-250x122","firmware_id":fid,
            "version":old["version"],"sha256":hashlib.sha256(image).hexdigest(),"application":base64.b64encode(image).decode()})
    return {"format":"elink-update-2","version":old["version"],"images":images}

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for key in ("classic","om","output"):parser.add_argument(key,type=Path)
    args=parser.parse_args()
    args.output.write_text(json.dumps(package(args.classic,args.om),ensure_ascii=False,separators=(",",":"))+"\n",encoding="utf-8")

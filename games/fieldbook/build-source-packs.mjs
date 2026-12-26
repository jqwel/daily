import {mkdirSync} from "node:fs";
import path from "node:path";
import {shards} from "../../shared/shard-store.mjs";

export function writeSourcePacks(folder,book,ids) {
    const root = path.join(folder,"source-packs");
    mkdirSync(root,{recursive:true});
    const written = new Set();
    function write(name,data) {
        const file = name+".js";
        shards.stage(path.join(root,file),"document.currentScript.records = "+JSON.stringify(data)+";\n");
        written.add(file);
    }
    function numericId(id) {
        if (!/^0x[A-F0-9]{8}$/.test(id)) throw Error("Invalid source ID: "+id);
        return Number(id);
    }
    const {sourceIdPageSize} = book;
    for (let start=0; start<ids.length; start+=sourceIdPageSize) {
        const values = ids.slice(start,start+sourceIdPageSize);
        let payload = values;
        if (book.sourceIdEncoding === "uint32-hex") {
            const bytes = Buffer.alloc(values.length*4);
            values.forEach((id,offset)=>bytes.writeUInt32BE(numericId(id),offset*4));
            payload = bytes.toString("base64");
        }
        write("ids-"+start/sourceIdPageSize,payload);
    }
    shards.restrict(root,name=>written.has(name));
}

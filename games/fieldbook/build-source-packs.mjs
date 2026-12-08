import {mkdirSync,readdirSync,readFileSync,unlinkSync} from "node:fs";
import path from "node:path";
import {runInNewContext} from "node:vm";
import {writeChanged} from "../../shared/write-generated-text.mjs";

export const reviewedBucket = runInNewContext(readFileSync(new URL("evidence.js",import.meta.url),"utf8")+
    "\nfieldbookReviewedBucket");

export function writeSourcePacks(folder,book,ids,reviewed) {
    const root = path.join(folder,"source-packs");
    mkdirSync(root,{recursive:true});
    const written = new Set();
    function write(name,data) {
        const file = name+".js";
        writeChanged(path.join(root,file),"document.currentScript.records = "+JSON.stringify(data)+";\n");
        written.add(file);
    }
    function numericId(id) {
        if (!/^0x[A-F0-9]{8}$/.test(id)) throw Error("Invalid source ID: "+id);
        return Number(id);
    }
    const {sourceIdPageSize,reviewedLineShards = 0} = book;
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
    const reviews = Array.from({length:reviewedLineShards},()=>Object.create(null));
    for (const [id,row] of Object.entries(reviewed)) {
        if (!reviewedLineShards) throw Error("Missing reviewed line shard configuration for "+book.id);
        const bucket = reviewedBucket(book,id);
        reviews[bucket][id] = row;
    }
    reviews.forEach((rows,bucket)=>write("reviewed-"+bucket,rows));
    for (const file of readdirSync(root,{withFileTypes:true})) {
        if (file.isFile() && /^(?:ids|reviewed)-\d+\.js$/.test(file.name) && !written.has(file.name))
            unlinkSync(path.join(root,file.name));
    }
}

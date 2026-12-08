import {randomUUID} from "node:crypto";
import {closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";

export function writeChanged(file,text) {
    if (!existsSync(file) || readFileSync(file,"utf8")!==text) writeGeneratedText(file,text);
}

export function writeGeneratedText(file, text) {
    const temporary = file + "." + randomUUID() + ".tmp";
    const descriptor = openSync(temporary, "wx");
    try {
        try {
            writeFileSync(descriptor, text);
        } finally {
            closeSync(descriptor);
        }
        // Windows readers can briefly hold the destination without delete sharing.
        const deadline = performance.now() + 3000;
        for (;;) {
            try {
                renameSync(temporary, file);
                break;
            } catch (error) {
                if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error.code)
                    || performance.now() >= deadline) throw error;
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
            }
        }
    } finally {
        rmSync(temporary, {force: true});
    }
}

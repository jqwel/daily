// 作品目录决定展示顺序。语料位置只供离线工具使用，页面仅接收展示所需字段。
import {existsSync,readFileSync,readdirSync} from "node:fs";

const root = new URL("../games/",import.meta.url);
const directory = readFileSync(new URL("index.html",root),"utf8").replace(/<!-- daily-off .*? -->/g,"");
export const directoryOrder = new Map([...directory.matchAll(/<a class="topic-row" href="([^"]+)"/g)]
    .map(([,href],index)=>["games/"+href,index]));

export function validateProject(folder,profile) {
    const {id,channels,localSource,source,authored,fieldbookNotes} = profile;
    if (id!==(folder==="gta-vi" ? "gta" : folder) || !/^[a-z][a-z0-9-]*$/.test(id) || id==="missions")
        throw Error("作品标识与目录不匹配 "+folder);
    if (!Array.isArray(channels) || channels.length>31 || new Set(channels).size!==channels.length ||
        channels.some(label=>typeof label!=="string" || !label.trim()))
        throw Error("出处筛选项无效 "+id);
    if (localSource!==undefined && localSource!=="ink")
        throw Error("未知的本地出处格式 "+id);
    if (fieldbookNotes!==undefined && (typeof fieldbookNotes!=="boolean" || !source))
        throw Error("缺少出处注释文件 "+id);
    for (const file of [source,authored]) {
        if (file!==undefined && (typeof file!=="string" || !/^games\/(?:[\w-]+\/)+[\w.-]+\.js(?:on)?$/.test(file)))
            throw Error("无效的语料路径 "+id);
    }
    return {...profile,page:"games/"+folder+"/index.html"};
}

export const registeredGames = new Map();
for (const folder of readdirSync(root,{withFileTypes:true})) {
    if (!folder.isDirectory() || folder.name.startsWith(".")) continue;
    const file = new URL(folder.name+"/project.json",root);
    if (!existsSync(file)) continue;
    const profile = validateProject(folder.name,JSON.parse(readFileSync(file,"utf8")));
    if (registeredGames.has(profile.id)) throw Error("重复的游戏标识 "+profile.id);
    registeredGames.set(profile.id,profile);
}

export function activeGames(profiles,states) {
    if (!states || Array.isArray(states) || typeof states!=="object") throw Error("无效的作品状态表");
    for (const [id,state] of Object.entries(states))
        if (!profiles.has(id) || !["hidden","removed"].includes(state)) throw Error("无效的清退作品或状态 "+id);
    const active=new Map([...profiles].filter(([id])=>!Object.hasOwn(states,id)));
    if (!active.size) throw Error("至少保留一款可用作品");
    return active;
}

export const gameAvailability=JSON.parse(readFileSync(new URL("../shared/game-availability.json",root),"utf8"));
export const gameProfiles=activeGames(registeredGames,gameAvailability);
export const inactive=id=>Object.hasOwn(gameAvailability,id==="missions" ? "gta" : id);
export const inactiveFolders=new Set([...registeredGames].filter(([id])=>inactive(id)).map(([,p])=>p.page.slice(0,-11)));

export function gamePage(id) {
    const owner = id==="missions" ? "gta" : id;
    return gameProfiles.get(owner)?.page ?? "games/"+owner+"/index.html";
}

export function browserProfiles(projects) {
    for (const id of gameProfiles.keys()) {
        if (!Object.hasOwn(projects,id)) throw Error("作品缺少词库 "+id);
    }
    const rank = id=>directoryOrder.get(gamePage(id)) ?? directoryOrder.size;
    return Object.fromEntries(Object.keys(projects).sort((a,b)=>rank(a)-rank(b)).map(id=>{
        const {channels,localSource,fieldbookNotes} = gameProfiles.get(id) ?? {};
        return [id,{channels,localSource,fieldbookNotes}];
    }));
}

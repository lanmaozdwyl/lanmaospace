import {cardPrefix} from './review-cards.mjs?v=20261229a';
import {readFocus,reconcileFocus} from './focus.mjs?v=20261229a';
import {studyPlan} from './study-plan.mjs';

const date = /^\d{4}-\d{2}-\d{2}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const textRecord = value => value && ['goal','review','next'].every(k => typeof value[k] === 'string');
function groups(uid) {
    return {
        card: [cardPrefix(uid),uuid,v=>typeof v?.question==='string' && typeof v.quote==='string' && typeof v.book==='string' && date.test(v.due)],
        note: ['lanmao_study_notes_v1_'+uid+'_',date,textRecord],
        draft: ['lanmao_study_draft_v1_'+uid+':',uuid,v=>date.test(v?.day)&&textRecord(v.values)&&textRecord(v.base)],
        schedule:['lanmao_study_schedule:'+uid,/^$/,v=>Boolean(studyPlan(v))],
        clock:['lanmao_focus_v3_'+uid,/^$/,v=>v && typeof v.remainingSeconds==='number']
    };
}
export function exportLearning(storage,uid,now=Date.now()) {
    const records=[];
    const entries=Object.entries(groups(uid));
    const originalPrefix='lanmao_study_recovery_v1_'+uid+':';
    for(let i=0;i<storage.length;i++){
        const key=storage.key(i);
        if(key?.startsWith(originalPrefix)){
            const parts=key.slice(originalPrefix.length).split(':');
            if(parts.length===2 && date.test(parts[0]) && uuid.test(parts[1])){
                const raw=storage.getItem(key);
                if(raw!==null)records.push({type:'note',id:parts[0],raw});
            }
            continue;
        }
        for(const [type,[prefix,idPattern,valid]] of entries){
            if(!key?.startsWith(prefix))continue;
            const id=key.slice(prefix.length);
            if(!idPattern.test(id))continue;
            // Preserve the original text for manual recovery. Storage I/O failures
            // still abort the export instead of silently dropping unavailable data.
            const raw=storage.getItem(key);
            if(raw===null)break;
            let value;
            try { value=JSON.parse(raw); } catch { /* raw is retained below */ }
            if(!valid(value)){
                records.push({type,id,raw});
                break;
            }
            if(type==='clock'){
                value=reconcileFocus(readFocus(JSON.stringify(value),now),now).state;
                value.isRunning=false;value.endTime=0;
            }
            records.push({type,id,value});
            break;
        }
    }
    return records;
}
export function restoreLearning(storage,uid,records){
    const allowed=groups(uid);
    let added=0, kept=0, failed=0;
    for(const row of records){
        try {
            if(!row || !Object.hasOwn(allowed,row.type))throw Error();
            const [prefix,idPattern,valid]=allowed[row.type];
            if(typeof row.id!=='string'||!idPattern.test(row.id)||!valid(row.value))throw Error();
            const key=prefix+row.id, raw=storage.getItem(key);
            if(raw!==null){
                const old=JSON.parse(raw);
                const emptyClock=row.type==='clock' && !old.plan&&!old.reviewWindow&&!old.totalMinutes&&!old.completedCount&&old.mode==='focus'&&old.remainingSeconds===1500&&!old.isRunning&&old.sound===true;
                if(!emptyClock){kept++;continue;}
            }
            const value=row.type==='clock'?{...readFocus(JSON.stringify(row.value),Date.now()),isRunning:false,endTime:0}:row.value;
            storage.setItem(key,JSON.stringify(value));added++;
        }catch{failed++;}
    }
    return {added,kept,failed};
}

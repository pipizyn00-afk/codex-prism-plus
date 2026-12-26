// Codex Prism local extension · GPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {scan,findFfmpeg,libraryPaths,failureReason,fail,sceneArgs,tilePreview} from '../src/daemon/workshop.mjs';

function sandbox(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'prism-we-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const put=(name,data='')=>{
    const file=path.join(dir,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,data);
    return file;
  };
  return {dir,put};
}
const content='steamapps/workshop/content/431960/';

test('FFmpeg is found in WinGet, PATH and package folders, but only as a complete pair',t=>{
  const {dir,put}=sandbox(t);
  const env={LOCALAPPDATA:path.join(dir,'local'),PATH:''};
  assert.equal(findFfmpeg({}),'');
  assert.equal(findFfmpeg(env),'');
  put('half/ffmpeg.exe');
  env.PATH=['relative','"'+path.join(dir,'half')+'"'].join(path.delimiter);
  assert.equal(findFfmpeg(env),'');
  // WinGet without link permission leaves the build only in Packages.
  const build='local/Microsoft/WinGet/Packages/Gyan.FFmpeg_x/ffmpeg-8.1-full_build/bin/';
  put(build+'ffmpeg.exe');put(build+'ffprobe.exe');
  assert.equal(findFfmpeg(env),path.join(dir,build.slice(0,-1)));
  put('tools/ffmpeg.exe');put('tools/ffprobe.exe');
  env.PATH='"'+path.join(dir,'tools')+'"';
  assert.equal(findFfmpeg(env),path.join(dir,'tools'));
  put('local/Microsoft/WinGet/Links/ffmpeg.exe');put('local/Microsoft/WinGet/Links/ffprobe.exe');
  assert.equal(findFfmpeg(env),path.join(dir,'local','Microsoft','WinGet','Links'));
});

test('library folders keep drive paths and ignore anything else',()=>{
  assert.deepEqual(libraryPaths('"0" { "path"  "D:\\\\Games\\\\Steam" } "1" { "path" "\\\\\\\\server\\\\x" } "2" {"path" "E:\\\\库"}'),
    ['D:\\Games\\Steam','E:\\库']);
});

test('scan reports what is missing, survives broken projects and lists new downloads first',async t=>{
  const {dir,put}=sandbox(t);
  const absent=await scan([path.join(dir,'nowhere')]);
  assert.equal(absent.catalog.size,0);
  assert.equal(absent.health.steam,false);
  const add=(id,project,files,age)=>{
    put(content+id+'/project.json',typeof project==='string'?project:JSON.stringify(project));
    for(const f of files)put(content+id+'/'+f,'x');
    const at=new Date(Date.now()-age*1000);
    fs.utimesSync(path.join(dir,content+id),at,at);
  };
  add('100',{type:'video',title:'Old',file:'a.mp4',preview:'preview.jpg'},['a.mp4','preview.jpg'],900);
  add('200',{type:'Web',title:'New',file:'index.html'},['index.html'],5);
  add('300',{type:'scene',title:'Scene',file:'scene.json'},['scene.pkg'],300);
  add('400','{broken',[],1);
  add('500',{type:'video',title:'Escape',file:'../100/a.mp4'},[],600);
  const first=await scan([dir,dir+path.sep]);
  assert.deepEqual([...first.catalog.values()].map(x=>[x.id,x.mode]),
    [['200','web'],['300','preview'],['500','preview'],['100','video']]);
  assert.equal(first.health.steam,true);
  assert.equal(first.health.engine,false);
  // The same scene becomes recordable once the engine is installed.
  put('steamapps/common/wallpaper_engine/wallpaper32.exe');
  const second=await scan([dir]);
  assert.equal(second.health.engine,true);
  assert.equal(second.catalog.get('300').mode,'scene');
});

test('a tile falls back to its original preview when no thumbnail can be made',async t=>{
  const {put}=sandbox(t);
  const image=put('preview.gif','GIF89a-not-decodable');
  assert.deepEqual(await tilePreview({image}),{thumb:Buffer.from('GIF89a-not-decodable').toString('base64'),mime:'image/gif'});
  assert.deepEqual(await tilePreview({image:put('big.png',Buffer.alloc(2*1024*1024+1))}),{thumb:'',mime:''});
  assert.deepEqual(await tilePreview({image:null}),{thumb:'',mime:''});
});

test('failures become stable codes and the scene helper runs under the default script policy',()=>{
  assert.equal(failureReason(fail('engine-off')),'engine-off');
  assert.equal(failureReason(Error('library-full')),'library-full');
  assert.equal(failureReason(Object.assign(Error(),{code:'ENOSPC'})),'disk-full');
  assert.equal(failureReason(Object.assign(Error(),{code:'ENOENT',path:'C:\\x\\ffprobe.exe'})),'ffmpeg-missing');
  assert.equal(failureReason(Object.assign(Error(),{killed:true})),'timeout');
  assert.equal(failureReason(Error('anything')),'failed');
  const args=sceneArgs('CodexPrismX',{engine:'engine',project:'project'});
  assert.equal(args[args.indexOf('-ExecutionPolicy')+1],'Bypass');
  assert.ok(args.indexOf('-ExecutionPolicy')<args.indexOf('-File'));
  assert.ok(fs.existsSync(args[args.indexOf('-File')+1]));
});

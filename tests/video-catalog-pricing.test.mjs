import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { estimateGraphCost } from '../src/estimate.mjs';
// Read-only snapshot: https://nano-gpt.com/api/v1/video-models, 2026-11-10.
const video = JSON.parse(readFileSync(new URL('./fixtures/video-pricing-2026-11-10.json', import.meta.url)));
function estimate(model, fields = {}, image = false, type = model === 'openjutsu' ? 'vedit' : 'ivideo') {
  return estimateGraphCost({nodes: [{id:'v', type, fields:{model, ...fields}}], links:image ? [{from:{node:'u',port:'image'},to:{node:'v',port:'image'}}] : []}, {video});
}
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);
test('Mischief uses requested seconds and resolution, never numeric metadata', () => {
  near(estimate('tbc/mischief-1').usd, .05);
  near(estimate('tbc/mischief-1', {duration:3, resolution:'480p'}).usd, .015);
  near(estimate('tbc/mischief-1', {duration:5, resolution:'480p'}).usd, .025);
});
test('OpenJutsu rounds source seconds, clamps duration, and adds NanoGPT image tariff', () => {
  const pictures = ['https://example.invalid/one.png', 'https://example.invalid/two.png'];
  const price = (duration, resolution, modelOpts={}, wired=true) => {
    const nodes = [
      {id:'clip', type:'vupload', fields:{video:'https://example.invalid/clip.mp4', duration}},
      {id:'v', type:'vedit', fields:{model:'openjutsu', duration:'5', resolution, modelOpts}},
    ];
    const links = [{from:{node:'clip',port:'video'},to:{node:'v',port:'video'}}];
    if (wired) {
      nodes.push({id:'pic', type:'upload', fields:{image:pictures[0]}});
      links.push({from:{node:'pic',port:'image'},to:{node:'v',port:'image'}});
    }
    return estimateGraphCost({nodes,links}, {video}).items.find(item => item.nodeId === 'v').usd;
  };
  near(price(3.1, '480p'), .21);
  near(price(.2, '480p'), .16);
  near(price(30), 1.51);
  near(price(3.1, '480p', {swap_type:'object'}, false), .20);
  near(price(3.1, '480p', {images:pictures}, false), .22);
  near(price(3.1, '480p', {images:pictures}), .21);
  assert.equal(price(3.1, '480p', {images:[{}]}, false), null);
  assert.equal(price(3.1, '480p', {images:pictures, imageUrl:pictures[0]}, false), null);
  assert.equal(price(3.1, '480p', {images:Array(5).fill(pictures[0])}, false), null);
  assert.equal(price(null, '480p'), null);
  assert.equal(estimate('openjutsu', {duration:3.1}).items[0].usd, null);
});
test('a source edit cannot borrow another rate, and an unknown output size only gives an upper estimate', () => {
  function edit(id, pricing, modelOpts, strict=false) {
    const fields = {model:id, duration:'3', resolution:'1080p', modelOpts};
    const graph = {
      nodes:[{id:'clip', type:'vupload', fields:{duration:5}}, {id:'v', type:'vedit', fields}],
      links:[{from:{node:'clip',port:'video'},to:{node:'v',port:'video'}}],
    };
    const parameters = id.startsWith('pruna') ? {draft:{type:'boolean',default:false}} : {creativity:{default:'1'}};
    const row = {id,pricing,supported_parameters:{parameters}};
    return estimateGraphCost(graph, {video:[row]}, {strict}).items.find(item => item.nodeId==='v');
  }
  const pruna = 'pruna-ai/p-video/edit';
  const full = {minimum_billable_duration:1,maximum_billable_duration:15,full_per_second:.045};
  near(edit(pruna, full, {}, true).usd, .225);
  assert.equal(edit(pruna, full, {draft:true}).usd, null);
  const flux = 'black-forest-labs/flux-3/video-upscale';
  const pricing = {minimum_billable_duration:1,maximum_billable_duration:20,per_second_by_mode_and_resolution:{
    precise:{'1080p':.084,'2k':.15,'4k':.33},creative:{'1080p':.12,'2k':.21,'4k':.474},
  }};
  near(edit(flux, pricing, {}).usd, 2.37);
  near(edit(flux, pricing, {creativity:'0'}).usd, 1.65);
  assert.equal(edit(flux, pricing, {}, true).usd, null);
  delete pricing.per_second_by_mode_and_resolution.creative['4k'];
  assert.equal(edit(flux, pricing, {}).usd, null);
});
test('LTX Quality bills rounded megapixel frames, with HDR and LoRA premium', () => {
  near(estimate('ltx-2.3-quality').usd, .002408 * 134);
  near(estimate('ltx-2.3-quality', {duration:10}).usd, .002408 * 223);
  near(estimate('ltx-2.3-quality', {modelOpts:{mode:'hdr'}}, false, 'vedit').usd, .002708 * 134);
  near(estimate('ltx-2.3-quality', {loras:[{url:'https://example.com/lora.safetensors'}]}).usd, .002708 * 134);
  near(estimate('ltx-2.3-quality', {modelOpts:{lora_url_1:'https://example.com/lora.safetensors'}}).usd, .002708 * 134);
  near(estimate('ltx-2.3-quality', {modelOpts:{lora_url_1:'  '}}).usd, .002408 * 134);
  assert.equal(estimate('ltx-2.3-quality').exact, false);
});

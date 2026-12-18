import assert from 'node:assert/strict'
import {test} from 'node:test'
import {describeScene,groundSceneLabels,type CropEvidence,type Scene,type SceneNode} from './scene.ts'

const node=(id:string,label:string,x:number,y:number,shape:SceneNode['shape']='box'):SceneNode=>
  ({id,label,shape,bounds:{x,y,width:150,height:80}})
const labels=['[1,2]','[1,2]','[3,4]','[1,1]','[2,2]','[3,3]','[4,4]']
const sample:Scene={
  nodes:[node('a','[1,4]',425,50),node('b','[1,2]',230,240),node('c','[3,4]',620,240),
    node('d','[1,1]',45,435),node('e','[2,2]',275,435),node('f','[3,3]',510,435),node('g','[4,4]',750,435)],
  edges:[['a','b'],['a','c'],['b','d'],['b','e'],['c','f'],['c','g']].map(([from,to])=>({from,to,label:'',arrow:false})),
}
test('grounds a seven-node drawing from cropped pixels without deduplicating equal real labels',()=>{
  const evidence:CropEvidence={width:500,height:250,notes:sample.nodes.map(({bounds},i)=>
    ({text:labels[i],rect:{x:Math.ceil((bounds.x+8)/2),y:Math.ceil((bounds.y+8)/4),width:55,height:13}}))}
  const result=groundSceneLabels(sample,evidence)
  assert.deepEqual(result.nodes.map(n=>n.label),labels)
  assert.equal(result.edges,sample.edges)
  assert.equal(result.nodes[0].id,sample.nodes[0].id)
  assert.equal(sample.nodes[0].label,'[1,4]')
  const facts=describeScene(result)
  assert.match(facts,/7 个节点、6 条连线/)
  assert.match(facts,/节点 1「\[1,2\]」 — 节点 2「\[1,2\]」/)
  assert.match(facts,/节点 2「\[1,2\]」 — 「\[2,2\]」/)
})

test('does not ground partial crop, multiple notes in one node, or a note shared by nodes',()=>{
  const scene:Scene={nodes:[
    node('n1','重叠框 1',100,100),node('n2','重叠框 2',170,100,'ellipse'),
    node('many','含两行',350,120,'diamond'),node('single','单一标签',700,500,'text'),
    node('crop','裁切框',845,650),
  ],edges:[]}
  const result=groundSceneLabels(scene,{width:1000,height:1000,notes:[
    {text:'旁边的字符',rect:{x:178,y:130,width:45,height:15}},
    {text:'文字 1',rect:{x:365,y:130,width:45,height:14}},
    {text:'文字 2',rect:{x:365,y:163,width:45,height:14}},
    {text:'可直接认读',rect:{x:710,y:510,width:110,height:23}},
    {text:'跨框文字',rect:{x:842,y:650,width:65,height:14}},
    {text:'越界',rect:{x:945,y:690,width:75,height:12}},
  ]})
  assert.deepEqual(result.nodes.map(n=>n.label),['重叠框 1','重叠框 2','含两行','可直接认读','裁切框'])
  assert.equal(groundSceneLabels(scene,{width:0,height:1000,notes:[]}),scene)
})

test('observed facts preserve labelled cycles, undirected links, and stable duplicate names',()=>{
  const scene:Scene={
    nodes:[node('c','',190,350,'text'),node('b','检查',300,20,'diamond'),node('a','检查',100,20,'ellipse')],
    edges:[
      {from:'a',to:'b',label:'通过',arrow:true},{from:'b',to:'a',label:'重试',arrow:true},
      {from:'b',to:'c',label:'备注',arrow:false}
    ],
  }
  assert.equal(describeScene(scene),[
    '图中有 3 个节点、3 条连线。',
    '节点：节点 1「检查」；节点 2「检查」；节点 3',
    '连线：节点 1「检查」 → 节点 2「检查」（通过）；节点 2「检查」 → 节点 1「检查」（重试）；节点 2「检查」 — 节点 3（备注）',
  ].join('\n'))
  const many:Scene={nodes:Array.from({length:96},(_,i)=>node(String(i),'很长的标签'.repeat(28)+i,0,i)),edges:[]}
  many.edges=many.nodes.slice(1).map((n,i)=>({from:String(i),to:n.id,arrow:true,label:'标注'.repeat(80)}))
  const facts=describeScene(many)
  assert.ok(facts.length<=1600)
  assert.ok(facts.includes('\n连线：'))
  assert.ok(facts.endsWith('…'))
})

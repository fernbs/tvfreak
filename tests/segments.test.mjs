import {test} from 'node:test'
import assert from 'node:assert/strict'
import {progressSegments} from '../src/lib/segments.ts'

test('Season segments preserve gaps and off-order viewing',()=>{
  assert.deepEqual(progressSegments(50,[true,false,true,false]),[1,0,1,0])
  assert.deepEqual(progressSegments(100,[true]),[1])
})
test('Percentages preserve partial steps, including on long seasons',()=>{
  assert.deepEqual(progressSegments(41,10).map(v=>Math.round(v*100)),[100,100,100,100,10,0,0,0,0,0])
  assert.equal(progressSegments(25,Array(40).fill(false)).reduce((a,b)=>a+b),5)
  assert.deepEqual(progressSegments(120,2),[1,1])
  assert.deepEqual(progressSegments(-5,2),[0,0])
})

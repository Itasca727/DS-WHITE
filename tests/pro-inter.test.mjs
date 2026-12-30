import test from 'node:test'
import assert from 'node:assert/strict'
import {outputBudget,verifyReduction,verifyRequest,parseEvents,reduction} from '../src/services/chat/inter-core.ts'
test('90% target and bounded old+new summary',()=>{assert.equal(outputBudget(600000),8000);assert.equal(outputBudget(1000),100);assert.equal(outputBudget(1000,true),50);assert.doesNotThrow(()=>verifyReduction(1000,200));assert.throws(()=>verifyReduction(1000,201));assert.throws(()=>verifyReduction(100000,8001));assert.throws(()=>verifyReduction(1000,1100));assert.equal(reduction(1000,100),.9)})
test('entire request must shrink and remain below original trigger',()=>{assert.doesNotThrow(()=>verifyRequest(880001,340000,880000));assert.throws(()=>verifyRequest(880001,880001,880000));assert.throws(()=>verifyRequest(950000,900000,880000))})
test('no-event rounds omitted, malformed or duplicate round IDs rejected',()=>{assert.deepEqual(parseEvents('[]',10),[]);assert.deepEqual(parseEvents('[{"round":4,"event":"约定周六见面"}]',10),[{round:4,event:'约定周六见面'}]);assert.throws(()=>parseEvents('[{"round":11,"event":"x"}]',10));assert.throws(()=>parseEvents('[{"round":1,"event":"a"},{"round":1,"event":"b"}]',10));assert.throws(()=>parseEvents('not json',10));assert.throws(()=>parseEvents('[{"round":1,"event":" "}]',10))})
test('invalid numeric values rejected',()=>{assert.throws(()=>verifyReduction(NaN,0));assert.throws(()=>verifyReduction(100,-1));assert.throws(()=>verifyRequest(100,NaN,90));assert.throws(()=>verifyReduction(0,0))})

test('validate request bounds while allowing manual compression',()=>{
  assert.throws(()=>verifyRequest(100,-1,90))
  assert.throws(()=>verifyRequest(100,50,NaN))
  assert.doesNotThrow(()=>verifyRequest(100,50,Infinity))
})
import { appendEventSummary, verifyIncrementalReduction, incrementalBudget } from '../src/services/chat/inter-core.ts'
test('manual edits survive empty batches and only new text is budgeted',()=>{
  const old='original\nmanual edit'.repeat(5000)
  assert.equal(appendEventSummary(old,''),old)
  assert.equal(appendEventSummary(old,'event'),old+'\nevent')
  assert.equal(incrementalBudget(2000),200)
  assert.equal(incrementalBudget(2000,true),100)
  assert.throws(()=>verifyIncrementalReduction(100,21))
  verifyIncrementalReduction(100,20)
})

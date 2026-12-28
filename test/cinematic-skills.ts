import assert from 'node:assert/strict'
import path from 'node:path'
import { Skills } from '../src/skills.js'

const s = new Skills(path.resolve('skills'))
for (const name of ['cinematic-direction', 'living-creature', 'liquid-contact']) {
  const skill = s.load(name)
  assert(s.catalogue().includes('- '+name+':'))
  assert(!s.catalogue([name]).includes('- '+name+':'))
  assert.throws(()=>s.load(name, undefined, [name]))
  assert(s.load('motion-director').content.includes(name))
  assert.equal(skill.otherFiles.length,2)
  for(const file of skill.otherFiles){
    const {content} = s.load(name,file)
    assert(content.length>350 && content.length<40000)
    assert(skill.content.includes(file))
    assert.equal((content.match(/```/g)||[]).length%2,0)
  }
  console.log(name,skill.otherFiles)
}

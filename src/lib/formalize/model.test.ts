import test from 'node:test'
import assert from 'node:assert/strict'
import { example, localDraft, triangleLayout, parseVisionOutput, analyzeCrop, variant, visionEndpoint } from './model.ts'

test('the reference example deterministically reconstructs the 6–8–10 triangle', () => {
  const result = localDraft(example)
  assert.equal(result.provenance, '本地规则')
  assert.equal(result.answer, 'AB = 10')
  assert.deepEqual(result.triangle, { corner: 'C', vertical: 'A', horizontal: 'B', rise: 6, run: 8 })
  const layout = triangleLayout(result.triangle!)
  assert.equal(layout.actualRatio, true)
  assert.equal((layout.cy - layout.vy) / (layout.hx - layout.x), 0.75)
  assert.equal(variant(result)?.answer, 'AB = 15')
})

test('supports another right corner and fullwidth digits; does not invent a different target', () => {
  assert.equal(localDraft('∠A＝９０°，BA＝５，CA＝１２，求 CB。').answer, 'BC = 13')
  assert.equal(localDraft('∠A=90°，BA=5，CA=12，求面积。').answer, '')
})

test('unknown, contradictory or unitful input stays a manual draft', () => {
  for (const input of [
    '某物体沿斜坡滑下。',
    '∠C=90°，AC=1m，BC=2cm，求 AB。',
    '∠C=90°，AC=2，CA=3，BC=4，求 AB。',
    '∠C=90°，AC=1/2，BC=2，求 AB。',
  ]) {
    assert.equal(localDraft(input).answer, '', input)
    assert.equal(localDraft(input).provenance, '手动', input)
  }
})

test('semantic parser rejects empty output, never accepts model-generated SVG as a diagram', () => {
  assert.throws(() => parseVisionOutput('{"title":"bad","question":""}'), /没有识别/)
  assert.throws(() => parseVisionOutput('not a JSON object'), /无法读取/)
  assert.equal(parseVisionOutput('```json\n{"question":"test", "triangle":{"corner":"<svg>", "vertical":"B", "horizontal":"C"}}\n```').triangle, null)
  assert.equal(parseVisionOutput('{"question":"test", "triangle":{"corner":"A", "vertical":"B", "horizontal":"C", "run":0}}').triangle!.run, null)
})

test('explicit vision request sends the crop only, excludes credentials and rejects redirects', async () => {
  const signal = new AbortController().signal
  const image = 'data:image/png;base64,iVBORw0KGgo='
  const mock: typeof fetch = async (input, options) => {
    assert.equal(String(input), 'https://vision.example/v1/chat/completions')
    assert.equal(options?.credentials, 'omit')
    assert.equal(options?.redirect, 'error')
    assert.equal(options?.signal, signal)
    assert.equal((options?.headers as Record<string,string>).Authorization, 'Bearer test')
    const request = JSON.parse(String(options?.body))
    assert.deepEqual(request.messages[1].content, [{ type: 'image_url', image_url: { url: image } }])
    assert.equal(request.model, 'vision-test')
    return Response.json({ choices: [{ message: { content: '{"question":"图中已经给出的题干。"}' } }] })
  }
  assert.equal((await analyzeCrop(image, { base: 'https://vision.example/v1/', token: 'test', model: 'vision-test' }, signal, mock)).provenance, '视觉模型')
  assert.equal(String(visionEndpoint('https://vision.example')), 'https://vision.example/chat/completions')
  assert.throws(() => visionEndpoint('http://vision.example/v1'), /HTTPS/)
  assert.throws(() => visionEndpoint('https://someone:password@vision.example/v1'), /账号密码/)
})

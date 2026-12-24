// 식품 이름 뒤 조사 선택: 받침 유무, ㄹ 받침의 "로", 괄호로 끝나는 이름, 숫자·영문 끝.
import assert from "node:assert/strict";
import { particle, withParticle } from "../lib/korean-particle.ts";

const cases = [
  ["만두", "이/가", "가"],
  ["양념육", "이/가", "이"],
  ["만두", "으로/로", "로"],
  ["양념육", "으로/로", "으로"],
  ["국/탕류", "으로/로", "로"], // ㄹ 받침
  ["샐러드", "과/와", "와"],
  ["닭튀김", "과/와", "과"],
  ["닭볶음(닭갈비)", "이/가", "가"], // 괄호 안 마지막 글자 기준
  ["과·채주스", "을/를", "를"],
  ["비타민C", "이/가", "가"],
  ["오메가3", "으로/로", "으로"],
  ["콜라겐", "은/는", "은"],
  ["Gel", "으로/로", "로"],
];

for (const [word, pair, expected] of cases) {
  assert.equal(particle(word, pair), expected, `${word} + ${pair}`);
}
assert.equal(withParticle("만두", "이/가"), "만두가");
assert.equal(withParticle("양념육", "으로/로"), "양념육으로");

console.log(`korean particle: ${cases.length + 2} assertions passed`);

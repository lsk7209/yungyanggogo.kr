// 식품군·식품 이름 뒤에 붙는 조사를 받침에 맞춰 고른다("만두가", "양념육이", "만두로", "양념육으로").
// 이름 끝의 괄호·따옴표 같은 문장부호는 건너뛰고, 숫자와 영문은 한국어로 읽는 소리 기준으로 본다.

type ParticlePair = "이/가" | "을/를" | "은/는" | "과/와" | "으로/로";

type FinalSound = "none" | "rieul" | "other";

const DIGIT_FINAL: Record<string, FinalSound> = {
  "0": "other", // 영
  "1": "rieul", // 일
  "2": "none", // 이
  "3": "other", // 삼
  "4": "none", // 사
  "5": "none", // 오
  "6": "other", // 육
  "7": "rieul", // 칠
  "8": "rieul", // 팔
  "9": "none", // 구
};

function finalSound(word: string): FinalSound {
  for (let index = word.length - 1; index >= 0; index -= 1) {
    const char = word[index];
    const code = char.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const jong = (code - 0xac00) % 28;
      if (jong === 0) return "none";
      return jong === 8 ? "rieul" : "other";
    }
    if (char in DIGIT_FINAL) return DIGIT_FINAL[char];
    if (/[a-z]/i.test(char)) {
      const lower = char.toLowerCase();
      if (lower === "l") return "rieul";
      if (lower === "m" || lower === "n") return "other";
      return "none";
    }
    // 괄호, 따옴표, 공백, 마침표 등은 건너뛴다.
  }
  return "none";
}

export function particle(word: string, pair: ParticlePair): string {
  const sound = finalSound(word);
  switch (pair) {
    case "이/가":
      return sound === "none" ? "가" : "이";
    case "을/를":
      return sound === "none" ? "를" : "을";
    case "은/는":
      return sound === "none" ? "는" : "은";
    case "과/와":
      return sound === "none" ? "와" : "과";
    case "으로/로":
      return sound === "other" ? "으로" : "로";
  }
}

export function withParticle(word: string, pair: ParticlePair): string {
  return `${word}${particle(word, pair)}`;
}

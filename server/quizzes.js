'use strict';
const fs = require('node:fs');
const path = require('node:path');

const QUIZ_DIR = path.join(__dirname, '..', 'quizzes');
const DEFAULT_TIME = 20;

function validate(raw) {
  if (!raw || typeof raw.title !== 'string' || !raw.title.trim()) return 'missing title';
  if (!Array.isArray(raw.questions) || raw.questions.length === 0) return 'no questions';
  for (const [i, q] of raw.questions.entries()) {
    const label = `question ${i + 1}`;
    if (typeof q.text !== 'string' || !q.text.trim()) return `${label}: missing text`;
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4) {
      return `${label}: needs 2-4 options`;
    }
    if (q.options.some((o) => typeof o !== 'string' || !o.trim())) return `${label}: empty option`;
    if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct >= q.options.length) {
      return `${label}: "correct" must be an option index`;
    }
    if (q.time !== undefined && (!Number.isInteger(q.time) || q.time < 5 || q.time > 120)) {
      return `${label}: "time" must be 5-120 seconds`;
    }
  }
  return null;
}

function normalize(id, raw) {
  return {
    id,
    title: raw.title.trim(),
    questions: raw.questions.map((q) => ({
      text: q.text.trim(),
      options: q.options.map((o) => o.trim()),
      correct: q.correct,
      time: q.time || DEFAULT_TIME,
    })),
  };
}

/** Reads quizzes/*.json on every call so new quizzes need no restart. */
function loadQuizzes() {
  const quizzes = new Map();
  let files = [];
  try {
    files = fs.readdirSync(QUIZ_DIR).filter((f) => f.endsWith('.json'));
  } catch (err) {
    console.warn(`Cannot read quiz directory: ${err.message}`);
  }
  for (const file of files) {
    const id = path.basename(file, '.json');
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(QUIZ_DIR, file), 'utf8'));
      const problem = validate(raw);
      if (problem) {
        console.warn(`Skipping quiz ${file}: ${problem}`);
        continue;
      }
      quizzes.set(id, normalize(id, raw));
    } catch (err) {
      console.warn(`Skipping quiz ${file}: ${err.message}`);
    }
  }
  return quizzes;
}

module.exports = { loadQuizzes, validate, normalize };

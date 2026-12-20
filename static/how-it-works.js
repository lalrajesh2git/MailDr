'use strict';

const examples = {
  approval: {
    email: 'Can we use the proposed reinforcement supplier? Please confirm before we place the order.',
    reply: 'Please submit the supplier credentials and test certificates for review. The fictional material specification, page 8, clause 3.2, requires written approval before using a substitute supplier.',
    review: 'For your review: Written approval is missing. Confirm the response timing before replying.'
  },
  drawing: {
    email: 'Which revision of the foundation drawing should our site team use?',
    reply: 'The fictional drawing register, Foundation tab, row 12, lists revision C as the current issue. Please confirm the site team has received that revision before proceeding.',
    review: 'For your review: Confirm receipt of revision C.'
  },
  schedule: {
    email: 'Please send the updated site programme by Friday and confirm the revised completion date.',
    reply: 'We are reviewing the requested programme update. The fictional progress report, page 2, records the previous target date. Please confirm the revised date before it is circulated.',
    review: 'For your review: Confirm the revised date and whether Friday is achievable.'
  }
};
const buttons = [...document.querySelectorAll('[data-sample]')];
const email = document.getElementById('sample-email');
const result = document.getElementById('sample-result');
const reveal = document.getElementById('sample-open');
const reply = document.getElementById('sample-reply');
const review = document.getElementById('sample-review');
let current = examples.approval;

function selectExample(button) {
  current = examples[button.dataset.sample];
  buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  email.textContent = current.email;
  result.hidden = true;
  reveal.setAttribute('aria-expanded', 'false');
}

buttons.forEach(button => button.addEventListener('click', () => selectExample(button)));
selectExample(buttons[0]);
reveal.addEventListener('click', () => {
  reply.textContent = current.reply;
  review.textContent = current.review;
  result.hidden = false;
  reveal.setAttribute('aria-expanded', 'true');
});

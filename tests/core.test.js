// Run with: node --test tests/core.test.js
const test = require('node:test'), assert = require('node:assert');
const C = require('../core.js');

test('old app data migrates the same way on every device, without duplicates', () => {
  const old = { food: [{ name: 'Toast', type: 'Breakfast', date: '2026-12-01', notes: '' }], water: { '2026-12-01': 3 }, goals: [{ name: 'Read', days: 3, completed: ['2026-12-01'] }] };
  const later = { ...old, goals: [{ name: 'Read', days: 3, completed: ['2026-12-02'] }] };
  const m = C.merge(old, later);
  assert.equal(m.food.length, 1); assert.equal(m.goals.length, 1);
  assert.equal(Object.keys(m.goals[0].marks).length, 2); assert.equal(m.water['2026-12-01'].n, 3);
});
test('edits replace, deletions stick, new devices lose nothing', () => {
  const a = { food: [{ id: 'x', u: 1, name: 'Soup', type: 'Lunch', date: '2026-12-01' }], workoutGoals: [{ id: 'w', u: 1, name: 'Walk', days: 3 }] };
  const b = { food: [{ ...a.food[0], u: 2, name: 'Tomato soup' }] };
  assert.deepEqual(C.merge(a, b).food.map(f => f.name), ['Tomato soup']);
  assert.equal(C.merge(C.empty(), a).workoutGoals.length, 1);
  assert.equal(C.merge(a, { deleted: { x: 5 } }).food.length, 0);
  assert.equal(C.stable(C.merge(a, b)), C.stable(C.merge(b, a)));
});
test('importing restores deleted entries once; a data reset is honoured', () => {
  const a = { food: [{ id: 'x', u: 1, name: 'Soup', type: 'Lunch', date: '2026-12-01' }] };
  let db = C.importBackup({ deleted: { x: 5 } }, a, 10);
  db = C.importBackup(db, a, 11);
  assert.equal(db.food.length, 1);
  assert.equal(C.merge({ resetAt: 100 }, a).food.length, 0);
  assert.equal(C.importBackup({ resetAt: 100 }, a, 200).food.length, 1);
});
test('label and watch text parsing ignores calories', () => {
  const l = C.parseLabel('Serving size 1 cup (240g)\nCalories 250\nTotal Fat 8g 10%\nTotal Carbohydrate 37g\nDietary Fiber 4 g\nProtein 9g\nIngredients: oats, milk.\n');
  assert.deepEqual([l.protein, l.carbs, l.fat, l.fiber], [9, 37, 8, 4]);
  assert.equal(l.ingredients, 'oats, milk.');
  assert.ok(!('calories' in l));
  const w = C.parseWorkout('Outdoor Walk\nWorkout Time 0:32:10\nDistance 1.52MI\nActive Calories 180CAL\nAvg. Heart Rate 112BPM');
  assert.deepEqual([w.name, w.minutes], ['Outdoor Walk', 32]);
  assert.ok(!/cal/i.test(w.notes));
});
test('streaks and rest reminders', () => {
  const goal = { name: 'Read', days: 1, marks: { '2026-12-15': { v: true, u: 1 } } };
  assert.equal(C.streak(goal, [], '2026-12-22'), 1);
  const acts = [0, 1, 2, 3, 4].map(i => ({ date: C.addDays('2026-12-22', -i), duration: 20 }));
  assert.ok(C.needsRest(acts, '2026-12-22'));
});

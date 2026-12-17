// Bench positions are metres east and north of the simulation origin.
const size = [840, 520];
const night = { leaf: [0.07, 0.045, 0.06], power: 0.05, grade: 0.35, mist: 0.15, fov: 50 };
export default (bench) => [
  { name: 'lakeside', size, view: bench([-86, -11], { turn: 0.35 }) },
  { name: 'courtyard', size, view: bench([-52, -79]) },
  { name: 'garden', size, view: bench([-18, 34], { turn: -0.2 }) },
  { name: 'central', size, view: bench([12, -33]) },
  { name: 'east', size, view: bench([79, -44]) },
  { name: 'amphitheatre', size, view: bench([37, 8]) },
  { name: 'playground', size, view: bench([105, 2], { turn: -0.3 }) },
  { name: 'west', size, view: bench([-93, 35]) },
  { name: 'long', size, view: bench([-53, 0]) },
  { name: 'dusk', size: [860, 620], view: [[0, -30, 12], [9, 60, 27]], look: { ...night, dusk: 0.95 } },
  { name: 'sunset', size: [860, 560], view: [[-40, -72, 11], [-28, 20, 23]], look: { ...night, dusk: 0.7 } },
];

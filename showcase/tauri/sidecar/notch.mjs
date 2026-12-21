// Where the agent appears (the panel's "Where I appear"): 'off' (beside the cursor, the default), 'drop' (the capsule
// at the top of the screen, on every desktop) or, with a notched screen (a Mac), 'spread' (widening out of the notch);
// without one, 'spread' is the capsule. See showcase/jarvis/notch.js.
// 'fixe': always on screen at a spot the user drags it to (config.fixedPos), never following the cursor.
export const pickNotch = ({ notchScreen, pick }) => (pick === 'fixe' ? 'fixe' : pick === 'drop' || (pick === 'spread' && !notchScreen) ? 'drop' : pick === 'spread' ? 'spread' : 'off');

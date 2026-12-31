import { writePilot } from './write-offline-pilot.mjs';

await writePilot(new URL('../src/test/aiPilot/', import.meta.url), 'Поиск по учебному делу', 'учебного поиска');

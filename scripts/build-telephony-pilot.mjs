import { writePilot } from './write-offline-pilot.mjs';

await writePilot(new URL('../src/test/telephonyPilot/', import.meta.url), 'Учебная телефония');

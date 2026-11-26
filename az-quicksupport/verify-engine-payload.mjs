import { readFile } from 'node:fs/promises';

const [archive, ...programs] = process.argv.slice(2);
if (!archive || programs.length === 0) throw new Error('Provide the engine ZIP and at least one launcher.');

const expected = await readFile(archive);
if (!expected.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
  throw new Error('The engine archive is not a ZIP.');
}
for (const program of programs) {
  const executable = await readFile(program);
  if (!executable.includes(expected)) throw new Error(`The engine archive differs in ${program}.`);
}

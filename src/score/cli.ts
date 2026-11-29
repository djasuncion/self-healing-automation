import { score } from "./score.ts";

const result = score(process.cwd());
console.log(result.lines.join("\n"));
process.exitCode = result.ok ? 0 : 1;

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint();
const ruleId = "akashic/no-empty-catch";

async function findings(code: string) {
  const [result] = await eslint.lintText(code, { filePath: "local-computer/src/example.mjs" });
  return result.messages.filter((message) => message.ruleId === ruleId || message.fatal);
}

describe(ruleId, () => {
  it.each([
    "try { work(); } catch {}",
    "try { work(); } catch { /* cleanup */ }",
    "try { work(); } catch { // akashic-allow-empty-catch:   \n}",
    "/* akashic-allow-empty-catch: already closed */ try { work(); } catch {}",
    "work().catch(() => {});",
    "work().catch(() => undefined);",
    "work().catch(function () {});",
  ])("reports %s", async (code) => {
    expect(await findings(code)).toMatchObject([{ ruleId, messageId: "empty", severity: 2 }]);
  });

  it.each([
    "try { work(); } catch (error) { console.warn(error); }",
    "try { work(); } catch (error) { throw error; }",
    "try { work(); } catch { // akashic-allow-empty-catch: already closed\n}",
    "work().catch(() => { /* akashic-allow-empty-catch: already closed */ });",
    "work().catch(error => recordFailure(error));",
    "work()[method](() => {});",
  ])("allows %s", async (code) => {
    expect(await findings(code)).toEqual([]);
  });
});

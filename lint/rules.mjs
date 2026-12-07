// Project lint rules. Each one replaces a rule that used to live in prose.

const WRITE_METHODS = new Set(["insert", "patch", "replace", "delete"]);

const noEmptyCatch = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      empty: "Handle or log the error. To ignore it intentionally, put '// akashic-allow-empty-catch: <reason>' inside the empty block and explain why.",
    },
  },
  create(context) {
    function checkBlock(block, reportAt) {
      if (block.body.length !== 0) return;
      const allowed = context.sourceCode.getCommentsInside(block).some((comment) =>
        /^akashic-allow-empty-catch:\s*\S/.test(comment.value.trim()),
      );
      if (!allowed) context.report({ node: reportAt, messageId: "empty" });
    }

    return {
      CatchClause(node) {
        checkBlock(node.body, node);
      },
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== "MemberExpression") return;
        const method = callee.computed ? callee.property.value : callee.property.name;
        if (method !== "catch") return;
        const handler = node.arguments[0];
        if (handler?.type !== "ArrowFunctionExpression" && handler?.type !== "FunctionExpression") return;
        if (handler.body.type === "BlockStatement") {
          checkBlock(handler.body, handler);
        } else if (handler.body.type === "Identifier" && handler.body.name === "undefined") {
          context.report({ node: handler, messageId: "empty" });
        }
      },
    };
  },
};

/**
 * Catalog rows must be written through the helpers in convex/catalogSnapshot.ts,
 * which keep the list summary, dirty bucket and site cache tag in step with the
 * entry. Needs type information: patch/replace/delete take a document ID, so the
 * table is read from the argument's Id<"..."> type.
 */
const catalogWrites = {
  meta: {
    type: "problem",
    schema: [{ type: "object", properties: { tables: { type: "array", items: { type: "string" } } }, additionalProperties: false }],
    messages: {
      direct: 'Write "{{table}}" through the helpers in convex/catalogSnapshot.ts (insertCatalogEntry, patchCatalogEntry, deleteCatalogEntry) so summaries and cache tags stay in step.',
    },
  },
  create(context) {
    const tables = new Set(context.options[0]?.tables ?? []);
    const services = context.sourceCode.parserServices;
    const checker = services?.program?.getTypeChecker();
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== "MemberExpression" || callee.property.type !== "Identifier") return;
        if (!WRITE_METHODS.has(callee.property.name)) return;
        const receiver = callee.object;
        if (receiver.type !== "MemberExpression" || receiver.property.type !== "Identifier" || receiver.property.name !== "db") return;
        const target = node.arguments[0];
        if (!target) return;
        const named = [];
        if (target.type === "Literal" && typeof target.value === "string") named.push(target.value);
        else if (checker) {
          const text = checker.typeToString(services.getTypeAtLocation(target));
          for (const match of text.matchAll(/Id<"([^"]+)">/g)) named.push(match[1]);
        }
        const table = named.find((name) => tables.has(name));
        if (table) context.report({ node, messageId: "direct", data: { table } });
      },
    };
  },
};

const FONT_FAMILY_CLASS = /(?:^|\s)font-(display|mono|sans)(?=\s|$)/g;

/** Every string a className attribute can contribute, including the branches of conditionals and helper calls. */
function classText(node, out = []) {
  if (!node || typeof node.type !== "string") return out;
  if (node.type === "Literal" && typeof node.value === "string") out.push(node.value);
  else if (node.type === "TemplateElement") out.push(node.value.cooked ?? "");
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") continue;
    if (Array.isArray(value)) for (const child of value) classText(child, out);
    else if (value && typeof value === "object") classText(value, out);
  }
  return out;
}

/**
 * Dates are data, so <time> is set in mono. The nearest font-family class on
 * the element or its JSX ancestors decides; serif there is the error.
 */
const datesInMono = {
  meta: {
    type: "suggestion",
    schema: [],
    messages: { serif: "Dates are data and are set in mono (font-mono); serif names the product and models." },
  },
  create(context) {
    return {
      "JSXOpeningElement[name.name='time']"(node) {
        for (let element = node.parent; element; element = element.parent) {
          if (element.type !== "JSXElement") continue;
          const attribute = element.openingElement.attributes.find(
            (candidate) => candidate.type === "JSXAttribute" && candidate.name.name === "className",
          );
          const families = [...classText(attribute?.value).join(" ").matchAll(FONT_FAMILY_CLASS)].map((match) => match[1]);
          if (families.length === 0) continue;
          if (families.includes("display")) context.report({ node, messageId: "serif" });
          return;
        }
      },
    };
  },
};

/**
 * monitoredSources.ownerKey is the lookup key. Every writer has to go through
 * normalizeOwnerKey, which trims and lowercases. A second writer that only
 * lowercases misses the row on the next sync and inserts a duplicate.
 */
const ownerKeyNormalized = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      raw: 'Set ownerKey with normalizeOwnerKey from src/lib/atlas/huggingface.ts. A raw lowercase or trim drifts from the key sync and webhooks look up.',
    },
  },
  create(context) {
    return {
      Property(node) {
        const key = node.key;
        const name = key.type === "Identifier" ? key.name : key.type === "Literal" ? key.value : null;
        if (name !== "ownerKey") return;
        const value = node.value;
        if (!value) return;
        if (value.type === "Identifier" && value.name === "ownerKey") return;
        if (value.type === "CallExpression" && value.callee.type === "Identifier" && value.callee.name === "normalizeOwnerKey") return;
        let callee = value.type === "CallExpression" ? value.callee : null;
        while (callee && callee.type === "CallExpression") callee = callee.callee;
        if (callee && callee.type === "MemberExpression" && callee.object.type === "Identifier" && callee.object.name === "v") return;
        context.report({ node, messageId: "raw" });
      },
    };
  },
};

export const akashic = {
  rules: {
    "catalog-writes-through-helpers": catalogWrites,
    "dates-in-mono": datesInMono,
    "owner-key-normalized": ownerKeyNormalized,
    "no-empty-catch": noEmptyCatch,
  },
};

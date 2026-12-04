// Project lint rules. Each one replaces a rule that used to live in prose.

const WRITE_METHODS = new Set(["insert", "patch", "replace", "delete"]);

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

export const akashic = {
  rules: { "catalog-writes-through-helpers": catalogWrites, "dates-in-mono": datesInMono },
};

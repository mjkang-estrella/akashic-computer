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

export const akashic = { rules: { "catalog-writes-through-helpers": catalogWrites } };

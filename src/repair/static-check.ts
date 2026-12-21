import ts from "typescript";

const globals = new Set(["Date", "Intl", "Number", "Math", "String", "Array", "Set", "Map", "undefined"]);
const members = new Set([
  "now", "expiresAt", "startedAt", "lastRunAt", "timeZone", "UTC", "parse", "DateTimeFormat", "getTime", "setTime",
  "getUTCFullYear", "getUTCMonth", "getUTCDate", "getUTCDay", "getUTCHours", "getUTCMinutes", "getUTCSeconds", "getUTCMilliseconds",
  "setUTCFullYear", "setUTCMonth", "setUTCDate", "setUTCHours", "setUTCMinutes", "setUTCSeconds", "setUTCMilliseconds",
  "formatToParts", "type", "value", "year", "month", "day", "hour", "minute", "second", "millisecond",
  "calendar", "numberingSystem", "hourCycle", "timeZoneName", "length", "size", "add", "has", "set", "get", "push", "find",
  "includes", "sort", "map", "filter", "slice", "split", "padStart", "abs", "floor", "ceil", "round", "trunc", "min", "max",
  "isFinite", "isInteger", "isNaN", "from", "isArray"
]);

const kind = ts.SyntaxKind;
const allowed = new Set<ts.SyntaxKind>([
  kind.FunctionDeclaration, kind.Parameter, kind.Block, kind.ReturnStatement, kind.VariableStatement, kind.VariableDeclarationList,
  kind.VariableDeclaration, kind.IfStatement, kind.ForStatement, kind.ForOfStatement, kind.SwitchStatement, kind.CaseBlock,
  kind.CaseClause, kind.DefaultClause, kind.BreakStatement, kind.ContinueStatement, kind.ExpressionStatement, kind.ThrowStatement,
  kind.ParenthesizedExpression, kind.ConditionalExpression, kind.BinaryExpression, kind.PrefixUnaryExpression, kind.PostfixUnaryExpression,
  kind.CallExpression, kind.NewExpression, kind.PropertyAccessExpression, kind.ElementAccessExpression, kind.ArrayLiteralExpression,
  kind.ObjectLiteralExpression, kind.PropertyAssignment, kind.ShorthandPropertyAssignment, kind.SpreadElement, kind.ArrowFunction,
  kind.Identifier, kind.NumericLiteral, kind.StringLiteral, kind.NoSubstitutionTemplateLiteral, kind.TemplateExpression, kind.TemplateSpan,
  kind.TemplateHead, kind.TemplateMiddle, kind.TemplateTail, kind.TrueKeyword, kind.FalseKeyword, kind.NullKeyword, kind.ExportKeyword,
  kind.TypeReference, kind.ArrayType, kind.NumberKeyword, kind.StringKeyword, kind.BooleanKeyword, kind.VoidKeyword, kind.UndefinedKeyword,
  kind.UnionType, kind.LiteralType, kind.TypeLiteral, kind.PropertySignature, kind.QuestionToken, kind.EqualsGreaterThanToken,
  kind.PlusToken, kind.MinusToken, kind.AsteriskToken, kind.AsteriskAsteriskToken, kind.SlashToken, kind.PercentToken,
  kind.EqualsToken, kind.PlusEqualsToken, kind.MinusEqualsToken, kind.LessThanToken, kind.LessThanEqualsToken, kind.GreaterThanToken,
  kind.GreaterThanEqualsToken, kind.EqualsEqualsEqualsToken, kind.ExclamationEqualsEqualsToken, kind.AmpersandAmpersandToken,
  kind.BarBarToken, kind.QuestionQuestionToken, kind.QuestionQuestionEqualsToken
]);
const identifier = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
const deny = /^(?:eval|Function|require|process|globalThis|global|module|exports|constructor|prototype|__proto__|fetch|Buffer|WebSocket|Worker|Deno|Bun|setTimeout|setInterval)$/;
const safeLiteral = /^[A-Za-z0-9 _.,:/()\-+%]*$/;
const no = (): never => { throw new Error("Replacement exceeds the permitted static TypeScript subset."); };

function tokens(text: string): string {
  const scanner = ts.createScanner(ts.ScriptTarget.ESNext, true, ts.LanguageVariant.Standard, text);
  const result: string[] = [];
  for (let token = scanner.scan(); token !== kind.EndOfFileToken; token = scanner.scan()) result.push(scanner.getTokenText());
  return result.join("\u0000");
}

function constant(node: ts.Expression): boolean {
  if (ts.isNumericLiteral(node) || ts.isStringLiteral(node)) return true;
  if (ts.isParenthesizedExpression(node)) return constant(node.expression);
  return ts.isBinaryExpression(node) && [kind.PlusToken, kind.MinusToken, kind.AsteriskToken, kind.SlashToken, kind.PercentToken].includes(node.operatorToken.kind) &&
    constant(node.left) && constant(node.right);
}

function importsAndExport(tree: ts.SourceFile) {
  const imports = tree.statements.filter(ts.isImportDeclaration);
  const exported = tree.statements.filter(ts.isFunctionDeclaration).filter(fn => fn.modifiers?.some(mod => mod.kind === kind.ExportKeyword));
  if (exported.length !== 1 || !exported[0].body) no();
  return { imports, fn: exported[0], signature: tokens(tree.text.slice(exported[0].getStart(tree), exported[0].body!.getStart(tree))) };
}

function hasForbiddenText(text: string): boolean {
  if (/^[^\S\r\n\u2028\u2029]*\/\/\//m.test(text) || /@(?:ts-|jsx|deno)|sourceMappingURL|https?:\/\/|-----BEGIN/i.test(text)) return true;
  // Each delimiter owns the whitespace directly before it; inspect only a bounded suffix.
  for (const delimiter of text.matchAll(/[:=]/g)) {
    let end = delimiter.index;
    while (end > 0 && /\s/.test(text[end - 1])) end--;
    if (/(?:api[_ -]?key|authorization|password|secret)$/i.test(text.slice(Math.max(0, end - 13), end))) return true;
  }
  return false;
}

/** Static restriction, not a correctness proof or a substitute for execution isolation. */
export function checkReplacement(original: string, replacement: string): void {
  if (tokens(original) === tokens(replacement) || hasForbiddenText(replacement)) no();
  const diagnostics = ts.transpileModule(replacement, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).diagnostics;
  if (diagnostics?.some(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)) no();
  const before = ts.createSourceFile("original.ts", original, ts.ScriptTarget.ESNext, true);
  const after = ts.createSourceFile("replacement.ts", replacement, ts.ScriptTarget.ESNext, true);
  const baseline = importsAndExport(before);
  const candidate = importsAndExport(after);
  if (candidate.signature !== baseline.signature || candidate.imports.length !== baseline.imports.length ||
      candidate.imports.some((item, index) => !item.importClause?.isTypeOnly || tokens(item.getText(after)) !== tokens(baseline.imports[index].getText(before)))) no();
  const local = new Set<string>();
  const typeNames = new Set<string>(["Date", "Set", "Map", "Array"]);
  for (const item of candidate.imports) {
    const imports = item.importClause?.namedBindings;
    if (imports && ts.isNamedImports(imports)) for (const binding of imports.elements) typeNames.add(binding.name.text);
  }
  const declarations = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isFunctionDeclaration(node) || ts.isParameter(node) || ts.isVariableDeclaration(node)) {
      const name = node.name;
      if (!name || !ts.isIdentifier(name) || !identifier.test(name.text) || deny.test(name.text) || globals.has(name.text)) return no();
      local.add(name.text);
    }
    ts.forEachChild(node, declarations);
  };
  for (const stmt of after.statements) {
    if (!ts.isImportDeclaration(stmt) && !ts.isFunctionDeclaration(stmt)) {
      if (!ts.isVariableStatement(stmt) || stmt.modifiers?.length || stmt.declarationList.getFirstToken(after)?.kind !== kind.ConstKeyword ||
          stmt.declarationList.declarations.some(d => !d.initializer || !constant(d.initializer))) no();
    }
    if (ts.isFunctionDeclaration(stmt) && (stmt.asteriskToken || !stmt.body || (stmt !== candidate.fn && stmt.modifiers?.length))) no();
    declarations(stmt);
  }
  const traverse = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) return;
    if (!allowed.has(node.kind)) no();
    if (ts.isPropertyAccessExpression(node) && !members.has(node.name.text)) no();
    if (ts.isElementAccessExpression(node) && !ts.isNumericLiteral(node.argumentExpression)) no();
    if (ts.isNewExpression(node) && !["Date", "Intl.DateTimeFormat", "Map", "Set"].includes(node.expression.getText(after))) no();
    if (ts.isStringLiteralLike(node) && (!safeLiteral.test(node.text) || node.text.length > 160)) no();
    if (ts.isIdentifier(node)) {
      const p = node.parent;
      const member = (ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p) || ts.isPropertySignature(p)) && p.name === node;
      if (!identifier.test(node.text) || deny.test(node.text) ||
          !(member ? members.has(node.text) : local.has(node.text) || globals.has(node.text) || typeNames.has(node.text))) no();
    }
    ts.forEachChild(node, traverse);
  };
  after.statements.forEach(traverse);
}

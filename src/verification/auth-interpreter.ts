import ts from "typescript";

export const POLICY = "auth-expression-v1";
export class AdmissionError extends Error {
  constructor(readonly reason: "source-limit" | "parse-error" | "unsupported-syntax" | "ast-budget") { super(reason); }
}

// This IR contains only numbers, booleans and references to the two injected instants.
type Num = { kind: "now" | "expiry" } | { kind: "number"; value: number };
type Op = "<" | "<=" | ">" | ">=" | "===" | "!==";
export type AuthExpression = { kind: "boolean"; value: boolean } | { kind: "compare"; op: Op; left: Num; right: Num };
const imports = new Map([["../temporal/clock.js", "Clock"], ["./types.js", "DemoSession"]]);
const operators = new Set<Op>(["<", "<=", ">", ">=", "===", "!=="]);
const no = (): never => { throw new AdmissionError("unsupported-syntax"); };

export function admitAuth(source: string): AuthExpression {
  if (Buffer.byteLength(source) > 8192) throw new AdmissionError("source-limit");
  let root: ts.SourceFile;
  try { root = ts.createSourceFile("candidate.ts", source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS); }
  catch (error) { if (error instanceof RangeError) throw new AdmissionError("ast-budget"); throw error; }
  // The parser exposes its syntax diagnostics on the parsed SourceFile; no emit or module resolution.
  const diagnostics = (root as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics;
  if (!Array.isArray(diagnostics) || diagnostics.length) throw new AdmissionError("parse-error");
  let count = 0;
  function budget(node: ts.Node, depth: number): void {
    if (++count > 128 || depth > 20) throw new AdmissionError("ast-budget");
    ts.forEachChild(node, child => budget(child, depth + 1));
  }
  budget(root, 0);
  if (root.referencedFiles.length || root.typeReferenceDirectives.length || root.libReferenceDirectives.length || root.statements.length !== 3) no();
  const seen = new Set<string>();
  for (const stmt of root.statements.slice(0, 2)) {
    if (!ts.isImportDeclaration(stmt) || stmt.modifiers?.length || stmt.attributes || !ts.isStringLiteral(stmt.moduleSpecifier)) return no();
    const path = stmt.moduleSpecifier.text;
    const clause = stmt.importClause;
    if (!clause?.isTypeOnly || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) return no();
    const [item] = clause.namedBindings.elements;
    if (seen.has(path) || clause.namedBindings.elements.length !== 1 || item.propertyName || item.name.text !== imports.get(path)) no();
    seen.add(path);
  }
  const fn = root.statements[2];
  if (!ts.isFunctionDeclaration(fn) || fn.name?.text !== "isSessionActive" || fn.modifiers?.length !== 1 ||
      fn.modifiers[0].kind !== ts.SyntaxKind.ExportKeyword || fn.asteriskToken || fn.typeParameters ||
      fn.type?.kind !== ts.SyntaxKind.BooleanKeyword || fn.parameters.length !== 2 || fn.body?.statements.length !== 1) return no();
  const params = fn.parameters.map((param, i) => {
    if (!ts.isIdentifier(param.name) || param.modifiers?.length || param.dotDotDotToken || param.questionToken || param.initializer ||
        !param.type || !ts.isTypeReferenceNode(param.type) || !ts.isIdentifier(param.type.typeName) || param.type.typeArguments ||
        param.type.typeName.text !== (i ? "Clock" : "DemoSession") || param.name.text === "this") return no();
    return param.name.text;
  });
  if (params[0] === params[1]) no();
  const stmt = fn.body.statements[0];
  if (!ts.isReturnStatement(stmt) || !stmt.expression) return no();
  const unwrap = (expr: ts.Expression): ts.Expression => {
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
    return expr;
  };
  const member = (expr: ts.Expression, name: string) => {
    expr = unwrap(expr);
    return ts.isPropertyAccessExpression(expr) && !expr.questionDotToken && expr.name.text === name ? unwrap(expr.expression) : undefined;
  };
  const call = (expr: ts.Expression, name: string) => {
    expr = unwrap(expr);
    return ts.isCallExpression(expr) && !expr.questionDotToken && !expr.typeArguments && !expr.arguments.length ? member(expr.expression, name) : undefined;
  };
  const named = (expr: ts.Expression | undefined, name: string) => expr !== undefined && ts.isIdentifier(expr) && expr.text === name;
  function number(expr: ts.Expression): Num {
    expr = unwrap(expr);
    if (ts.isNumericLiteral(expr) && /^(?:0|[1-9][0-9]*)$/.test(expr.getText(root))) {
      const value = Number(expr.text);
      if (Number.isSafeInteger(value)) return { kind: "number", value };
    }
    const receiver = call(expr, "getTime");
    if (receiver && named(member(receiver, "expiresAt"), params[0])) return { kind: "expiry" };
    if (receiver && named(call(receiver, "now"), params[1])) return { kind: "now" };
    return no();
  }
  const expr = unwrap(stmt.expression);
  if (expr.kind === ts.SyntaxKind.TrueKeyword || expr.kind === ts.SyntaxKind.FalseKeyword) return { kind: "boolean", value: expr.kind === ts.SyntaxKind.TrueKeyword };
  if (!ts.isBinaryExpression(expr)) return no();
  const op = expr.operatorToken.getText(root) as Op;
  if (!operators.has(op)) no();
  return { kind: "compare", op, left: number(expr.left), right: number(expr.right) };
}

export function evaluateAuth(expression: AuthExpression, now: number, expiry: number): boolean {
  if (![now, expiry].every(n => Number.isSafeInteger(n) && Math.abs(n) <= 8.64e15)) throw new RangeError("invalid-instant");
  if (expression.kind === "boolean") return expression.value;
  const value = (operand: Num) => operand.kind === "number" ? operand.value : operand.kind === "now" ? now : expiry;
  const left = value(expression.left), right = value(expression.right);
  switch (expression.op) {
    case "<": return left < right;
    case "<=": return left <= right;
    case ">": return left > right;
    case ">=": return left >= right;
    case "===": return left === right;
    case "!==": return left !== right;
  }
}

import type { GraphSchemaFile, PropertyConstraints, PropertyField } from "../schema/graphSchema.ts";

/**
 * Validate node properties against schema constraint definitions.
 * Returns an array of violation objects with { field, value, constraint, message }.
 * This is optional and configurable; violations can be attached as metadata
 * or used to reject mutations depending on ingestion mode and schema.strict config.
 *
 * @param {object} graphPayload - Normalized graph payload ({ nodes, relations })
 * @param {object} schema - Loaded graph schema with nodeProperties.fields and relationshipProperties.fields
 * @param {object} [options]
 * @param {boolean} [options.strict=false] - If true, violations are returned as errors (strings); otherwise as warnings
 * @returns {{ violations: Array<{field:string, value:*, constraint:string, message:string, record:object}>, errors: string[] }}
 */
export interface ConstraintViolation {
	field: string;
	value: unknown;
	constraint: string;
	message: string;
	record: object;
}

// Reads each constrained field by name, so it takes raw records as well as normalized ones.
export function validatePropertyConstraints(
	graphPayload: { nodes?: object[]; relations?: object[] },
	schema: GraphSchemaFile,
	{ strict = false }: { strict?: boolean } = {},
): { violations: ConstraintViolation[]; errors: string[] } {
	const violations: ConstraintViolation[] = [];
	const errors: string[] = [];

	const nodeFieldMap = buildFieldMap(schema.nodeProperties?.fields);
	const relationFieldMap = buildFieldMap(schema.relationshipProperties?.fields);

	for (const node of graphPayload.nodes ?? []) {
		for (const [fieldName, constraints] of nodeFieldMap) {
			const value = (node as unknown as Record<string, unknown>)[fieldName];
			const result = checkConstraints(fieldName, value, constraints, node);
			if (result) {
				violations.push(result);
				if (strict) {
					errors.push(result.message);
				}
			}
		}
		// Check immutable by comparing against existing node? Not possible without DB lookup here.
	}

	for (const relation of graphPayload.relations ?? []) {
		for (const [fieldName, constraints] of relationFieldMap) {
			const value = (relation as unknown as Record<string, unknown>)[fieldName];
			const result = checkConstraints(fieldName, value, constraints, relation);
			if (result) {
				violations.push(result);
				if (strict) {
					errors.push(result.message);
				}
			}
		}
	}

	return { violations, errors };
}

function buildFieldMap(fields: PropertyField[] = []): Map<string, PropertyConstraints> {
	const map = new Map<string, PropertyConstraints>();
	for (const field of fields) {
		if (field.constraints && typeof field.constraints === "object" && Object.keys(field.constraints).length > 0) {
			map.set(field.name, field.constraints);
		}
	}
	return map;
}

function checkConstraints(fieldName: string, value: unknown, constraints: PropertyConstraints, record: object): ConstraintViolation | null {
	if (constraints.pattern && value && !new RegExp(constraints.pattern).test(String(value))) {
		return {
			field: fieldName,
			value,
			constraint: `pattern: ${constraints.pattern}`,
			message: `Field "${fieldName}" value "${value}" does not match required pattern ${constraints.pattern}.`,
			record,
		};
	}

	if (constraints.maxLength !== undefined && constraints.maxLength !== null && value && String(value).length > constraints.maxLength) {
		return {
			field: fieldName,
			value,
			constraint: `maxLength: ${constraints.maxLength}`,
			message: `Field "${fieldName}" value exceeds maximum length of ${constraints.maxLength}.`,
			record,
		};
	}

	// List fields (scope) are checked value by value.
	const values = Array.isArray(value) ? value : [value];
	const allowedValues = constraints.allowedValues;
	if (allowedValues && Array.isArray(allowedValues) && value && values.some((item) => !allowedValues.includes(String(item)))) {
		return {
			field: fieldName,
			value,
			constraint: `allowedValues: [${allowedValues.join(", ")}]`,
			message: `Field "${fieldName}" value "${value}" is not in allowed values: ${allowedValues.join(", ")}.`,
			record,
		};
	}

	return null;
}

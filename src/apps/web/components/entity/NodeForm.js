import { useEffect, useState } from "preact/hooks";
import { Field } from "../common/Field.js";
import { ScopeField } from "../common/ScopeField.js";
import { parseScope } from "../../lib/scope.js";
import { toSnakeCase, displayText } from "../../lib/utils.js";

export function createNodeDraft(node) {
	return {
		label: node?.label ?? "",
		name: node?.name ?? "",
		type: node?.type ?? "",
		description: displayText(node?.description),
		scope: parseScope(node?.scope),
	};
}

export function NodeForm({
	deleteLabel = "Delete",
	draft: controlledDraft,
	node,
	nodeTypes = [],
	onCancel,
	onDelete,
	onDraftChange,
	onSave,
	saveLabel = "Save node",
	nodeScopeDimensions = null,
	nodeTypePrefixes = {},
}) {
	const isControlled = Boolean(controlledDraft && onDraftChange);
	// The id is node:<name>, so nodes already in the graph keep their name. Pending items without an
	// approved DB version (new in a proposal) can still be renamed.
	const isNameLocked = Boolean(node?.id) && (!node.pendingHitl || Boolean(node.approved));
	const [localDraft, setLocalDraft] = useState(() => createNodeDraft(node));
	const draft = isControlled ? controlledDraft : localDraft;
	const setDraft = isControlled ? onDraftChange : setLocalDraft;

	useEffect(() => {
		if (!isControlled) {
			setLocalDraft(createNodeDraft(node));
		}
	}, [isControlled, node]);

	function updateField(field, value) {
		setDraft((current) => ({ ...current, [field]: value }));
	}

	// A name left empty is derived from the label with the type's name prefix (the server derives it the same way).
	const namePrefix = nodeTypePrefixes[toSnakeCase(draft.type)] ?? "";
	const labelName = toSnakeCase(draft.label);
	const derivedName = namePrefix && labelName && !labelName.startsWith(namePrefix) ? `${namePrefix}${labelName}` : labelName;

	function handleSubmit(event) {
		event.preventDefault();
		onSave({ ...draft, name: isNameLocked ? node.name : draft.name || derivedName });
	}

	return (
		<form class="edit-form" onSubmit={handleSubmit}>
			<Field label="Label">
				<input value={draft.label} onInput={(event) => updateField("label", event.currentTarget.value)} required />
			</Field>
			<Field label="Name">
				<input
					value={draft.name}
					onInput={(event) => updateField("name", event.currentTarget.value)}
					placeholder={derivedName || (namePrefix ? `${namePrefix}derived_from_label` : "derived_from_label")}
					readOnly={isNameLocked}
					title={isNameLocked ? "The name is this node's permanent id. Change the label instead." : namePrefix ? `New ${toSnakeCase(draft.type)} nodes need names starting with ${namePrefix}.` : undefined}
				/>
			</Field>
			<Field label="Type">
				<datalist id="node-type-options">
					{nodeTypes.map((type) => (
						<option value={type} key={type}>
							{type}
						</option>
					))}
				</datalist>
				<input list="node-type-options" value={draft.type} onInput={(event) => updateField("type", event.currentTarget.value)} placeholder="Choose a schema type" required />
			</Field>
			{nodeScopeDimensions && (
				<Field label="Scope">
					<ScopeField value={draft.scope ?? []} dimensions={nodeScopeDimensions} onChange={(scope) => updateField("scope", scope)} />
				</Field>
			)}
			<Field label="Description">
				<textarea rows="4" value={draft.description} onInput={(event) => updateField("description", event.currentTarget.value)} />
			</Field>
			<div class="form-actions">
				<button type="submit" class="primary">{saveLabel}</button>
				{onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
				{onDelete && <button type="button" class="danger-button" onClick={onDelete}>{deleteLabel}</button>}
			</div>
		</form>
	);
}

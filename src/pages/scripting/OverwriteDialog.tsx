import Modal from "@/components/Modal.tsx";
import {useOverwriteQuestion} from "@/lib/scripting/overwrite.ts";

export default function OverwriteDialog() {
    const question = useOverwriteQuestion();
    if (!question) return null;
    return (
        <Modal title="Replace existing file?" onClose={() => question.answer(false)}>
            <p className="mb-4 text-label text-text-secondary">
                <span className="font-mono text-text-primary">{question.path}</span> already exists. Overwriting it can't
                be undone.
            </p>
            <div className="flex justify-end gap-2">
                <button
                    type="button"
                    onClick={() => question.answer(false)}
                    className="h-control-sm bg-layer-02 px-4 text-label text-text-primary hover:bg-layer-hover-02"
                >
                    Cancel
                </button>
                <button
                    type="button"
                    onClick={() => question.answer(true)}
                    className="h-control-sm bg-red-60 px-4 text-label text-text-on-color hover:opacity-90"
                >
                    Overwrite
                </button>
            </div>
        </Modal>
    );
}

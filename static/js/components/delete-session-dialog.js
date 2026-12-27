/**
 * Delete a processing session
 * Shows what would be lost, and asks for the session's name before it deletes anything
 */

const DeleteSessionDialog = {
    template: `
        <div v-if="show" data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 300;">
            <form class="bg-white rounded-lg w-full max-w-lg flex flex-col text-sm" style="max-height: 92vh;" role="dialog" aria-modal="true" aria-labelledby="delete-title" @submit.prevent="remove">
                <h3 id="delete-title" class="text-lg font-bold px-5 py-4 border-b">Delete this processing session?</h3>

                <div class="flex-1 overflow-y-auto px-5 py-4">
                    <p v-if="!preview" class="text-gray-600">Checking what is in it…</p>
                    <template v-else>
                        <p><strong>{{ preview.name }}</strong> will be removed from AstroCat. Your original FITS files and anything already in S3 are not touched.</p>

                        <label v-if="preview.folder" class="flex items-start gap-3 mt-4 cursor-pointer">
                            <input v-model="removeFiles" type="checkbox" class="w-5 h-5 flex-shrink-0">
                            <span>
                                <strong>Also delete its folder</strong>
                                <span v-if="outputs" class="block" :class="removeFiles ? 'text-red-700 font-semibold' : 'text-gray-600'">{{ outputs }}</span>
                                <span class="block text-gray-600">{{ preview.links }} links to original files</span>
                                <span class="block text-xs text-gray-500 font-mono break-all">{{ preview.folder }}</span>
                            </span>
                        </label>
                        <p v-if="removeFiles && preview.files.final.count" class="mt-2 p-3 rounded" :class="backup ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'">
                            {{ backup === null ? "The backup status isn't available, so check that you have a copy of the final images." : backup ? 'The final images are backed up to S3.' : 'The final images are not all backed up to S3.' }}
                        </p>

                        <label v-if="preview.has_notes" class="flex items-center gap-3 mt-4 cursor-pointer">
                            <input v-model="removeNotes" type="checkbox" class="w-5 h-5 flex-shrink-0">
                            <strong>Also delete its notes</strong>
                        </label>

                        <label class="block mt-4">
                            Type the session's name to confirm
                            <input ref="name" v-model="typed" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" class="block w-full border border-gray-300 rounded px-3 py-2 mt-1">
                        </label>
                        <p v-if="error" role="alert" class="mt-3 text-red-700">{{ error }}</p>
                    </template>
                </div>

                <div class="flex justify-end gap-2 px-5 py-3 border-t bg-gray-50 rounded-b-lg">
                    <button type="button" data-dialog-close class="dash-button" :disabled="deleting" @click="close">Cancel</button>
                    <button type="submit" class="dash-button danger" :disabled="!confirmed || deleting">{{ deleting ? 'Deleting…' : removeFiles ? 'Delete session and files' : 'Delete session' }}</button>
                </div>
            </form>
        </div>
    `,

    data() {
        return { show: false, preview: null, backup: null, removeFiles: false, removeNotes: false, typed: '', deleting: false, error: '', request: 0 };
    },

    computed: {
        confirmed() {
            const plain = (text) => text.trim().replace(/\s+/g, ' ').toLowerCase();
            return !!this.preview && plain(this.typed) === plain(this.preview.name);
        },

        outputs() {
            const { final, intermediate, other } = this.preview.files;
            const parts = [[final, 'final'], [intermediate, 'intermediate'], [other, 'other']].filter(([f]) => f.count)
                .map(([f, kind]) => `${f.count} ${kind} ${f.count === 1 ? 'file' : 'files'} (${this.size(f.size)})`);
            return parts.join(', ');
        },
    },

    methods: {
        async ask(sessionId) {
            const request = ++this.request;
            Object.assign(this, { show: true, preview: null, backup: null, removeFiles: false, removeNotes: false, typed: '', deleting: false, error: '' });
            fetch(`/s3-backup/api/processing-session/${sessionId}/backup-status`)
                .then(r => r.ok ? r.json() : null)
                .then(status => { if (status?.final.total_files && request === this.request) this.backup = status.final.is_complete; })
                .catch(() => {});
            try {
                const { data } = await ApiService.processingSessions.getDeletePreview(sessionId);
                if (request !== this.request) return;
                this.preview = data;
                await this.$nextTick();
                this.$refs.name.focus();
            } catch (error) {
                if (request !== this.request) return;
                this.close();
                alert(`Failed to check the session: ${error.response?.data?.detail || error.message}`);
            }
        },

        async remove() {
            if (!this.confirmed || this.deleting) return;
            this.deleting = true;
            this.error = '';
            try {
                await ApiService.processingSessions.delete(this.preview.id, { removeFiles: this.removeFiles, removeNotes: this.removeNotes });
            } catch (error) {
                this.error = `Failed to delete the session: ${error.response?.data?.detail || error.message}`;
                return;
            } finally {
                this.deleting = false;
            }
            this.close();
            this.$root.$refs.processingDetailsModal.closeSessionDetailsModal();
            this.$root.loadProcessingSessions();
            await window.refreshStats();
        },

        close() {
            this.request++;  // ignore replies that are still on their way
            this.show = false;
        },

        size(bytes) {
            const units = ['B', 'KB', 'MB', 'GB', 'TB'];
            let i = 0;
            for (; bytes >= 1024 && i < units.length - 1; i++) bytes /= 1024;
            return `${bytes.toFixed(bytes < 10 && i ? 1 : 0)} ${units[i]}`;
        },
    }
};

window.DeleteSessionDialog = DeleteSessionDialog;

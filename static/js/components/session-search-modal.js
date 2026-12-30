/**
 * Session Search Modal
 *
 * Faceted search over imaging sessions. Each selector's options are narrowed
 * by the other selections (server computes facets), results are grouped by
 * imaging session, and selected sessions' matching files can be handed to the
 * existing "add to new / existing processing set" modals.
 */

const SessionSearchModal = {
    components: { 'facet-select': FacetSelect },

    template: `
        <div v-if="show" data-dialog class="session-search-modal fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 200;" @click.self="close">
            <div class="bg-white rounded-lg shadow-xl w-full max-w-6xl flex flex-col" style="max-height: 92vh;">
                <!-- Header -->
                <div class="flex justify-between items-center px-6 py-4 border-b">
                    <h2 class="text-xl font-bold">🔎 Search Imaging Sessions</h2>
                    <button data-dialog-close aria-label="Close" @click="close" class="text-gray-500 hover:text-gray-800 text-2xl leading-none">&times;</button>
                </div>

                <!-- Criteria -->
                <div class="px-6 py-4 border-b bg-gray-50">
                    <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
                        <facet-select v-for="facet in facetDefs" :key="facet.key"
                            :label="facet.label" :all-text="facet.all" :options="facets[facet.key] || []"
                            v-model="criteria[facet.key]" @change="search"></facet-select>

                        <div>
                            <label class="block text-xs font-medium text-gray-700 mb-1">Date From</label>
                            <input v-model="criteria.date_start" type="date" :min="dateRange.min" :max="dateRange.max" @change="search" class="w-full text-xs border border-gray-300 rounded px-2 py-1">
                        </div>
                        <div>
                            <label class="block text-xs font-medium text-gray-700 mb-1">Date To</label>
                            <input v-model="criteria.date_end" type="date" :min="dateRange.min" :max="dateRange.max" @change="search" class="w-full text-xs border border-gray-300 rounded px-2 py-1">
                        </div>
                    </div>
                    <div class="flex justify-between items-center mt-3 text-xs text-gray-600">
                        <span>
                            <template v-if="dateRange.min">Data available {{ dateRange.min }} → {{ dateRange.max }}.</template>
                            Targets list light frames only; choosing a target limits results to lights.
                        </span>
                        <button @click="resetCriteria" class="btn btn-gray text-xs">Reset</button>
                    </div>
                </div>

                <!-- Results -->
                <div class="flex-1 overflow-auto px-6 py-3" :class="{ 'opacity-50': loading }">
                    <div class="flex justify-between items-center mb-2 text-sm">
                        <span class="text-gray-700">
                            <strong>{{ sessions.length }}</strong> sessions, <strong>{{ totalFiles }}</strong> matching files
                        </span>
                        <span v-if="selectedIds.length" class="text-blue-700">
                            {{ selectedIds.length }} selected · {{ selectedFileCount }} files
                        </span>
                    </div>

                    <div v-if="error" class="error-message mb-2">{{ error }}</div>

                    <table v-if="sessions.length" class="min-w-full text-sm">
                        <thead class="bg-gray-100 sticky top-0">
                            <tr>
                                <th class="px-2 py-2 text-left w-8">
                                    <input type="checkbox" :checked="allSelected" :indeterminate.prop="someSelected" @change="toggleAll($event.target.checked)">
                                </th>
                                <th class="px-2 py-2 text-left">Date</th>
                                <th class="px-2 py-2 text-left">Camera / Telescope</th>
                                <th class="px-2 py-2 text-left">Targets</th>
                                <th class="px-2 py-2 text-left">Filters</th>
                                <th class="px-2 py-2 text-left">Frames</th>
                                <th class="px-2 py-2 text-right">Light Integration</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="s in sessions" :key="s.session_id" class="border-b hover:bg-blue-50 cursor-pointer" :class="{ 'bg-blue-50': selected[s.session_id] }" @click="toggleRow(s.session_id)">
                                <td class="px-2 py-1" @click.stop>
                                    <input type="checkbox" v-model="selected[s.session_id]">
                                </td>
                                <td class="px-2 py-1 whitespace-nowrap">
                                    <a class="text-blue-600 hover:underline" @click.stop="openSession(s.session_id)">{{ s.session_date }}</a>
                                    <div class="text-xs text-gray-400 font-mono">{{ s.session_id }}</div>
                                </td>
                                <td class="px-2 py-1">{{ s.camera }}<div class="text-xs text-gray-500">{{ s.telescope }}</div></td>
                                <td class="px-2 py-1">{{ s.objects.join(', ') || '—' }}</td>
                                <td class="px-2 py-1">{{ s.filters.join(', ') || '—' }}</td>
                                <td class="px-2 py-1 whitespace-nowrap">{{ frameSummary(s) }}</td>
                                <td class="px-2 py-1 text-right whitespace-nowrap">{{ formatDuration(s.light_integration_sec) }}</td>
                            </tr>
                        </tbody>
                    </table>
                    <div v-else-if="!loading" class="text-center text-gray-500 py-10">No imaging sessions match these criteria.</div>
                </div>

                <!-- Footer actions -->
                <div class="flex flex-wrap gap-3 justify-between items-center px-6 py-4 border-t">
                    <span class="text-xs text-gray-500">Only files matching the criteria are added from each selected session.</span>
                    <div class="flex flex-wrap gap-2">
                        <button @click="addToProcessing('new')" :disabled="!selectedIds.length || busy" class="btn btn-green">➕ Add to New Processing Set</button>
                        <button @click="addToProcessing('existing')" :disabled="!selectedIds.length || busy" class="btn btn-blue">📁 Add to Existing Processing Set</button>
                    </div>
                </div>
            </div>
        </div>
    `,

    data() {
        return {
            show: false,
            loading: false,
            busy: false,
            error: '',
            facetDefs: [
                { key: 'objects', label: 'Target', all: 'All Targets' },
                { key: 'cameras', label: 'Camera', all: 'All Cameras' },
                { key: 'telescopes', label: 'Telescope', all: 'All Telescopes' },
                { key: 'filters', label: 'Filter', all: 'All Filters' },
                { key: 'frame_types', label: 'Frame Type', all: 'All Frame Types' },
            ],
            criteria: this.emptyCriteria(),
            facets: {},
            dateRange: { min: null, max: null },
            sessions: [],
            totalFiles: 0,
            selected: {},
            requestSeq: 0,
        };
    },

    computed: {
        selectedIds() {
            return this.sessions.filter(s => this.selected[s.session_id]).map(s => s.session_id);
        },
        selectedFileCount() {
            return this.sessions.filter(s => this.selected[s.session_id]).reduce((n, s) => n + s.file_count, 0);
        },
        allSelected() {
            return this.sessions.length > 0 && this.selectedIds.length === this.sessions.length;
        },
        someSelected() {
            return this.selectedIds.length > 0 && !this.allSelected;
        },
    },

    methods: {
        emptyCriteria() {
            return { objects: [], cameras: [], telescopes: [], filters: [], frame_types: [], date_start: '', date_end: '' };
        },

        open(initial = {}) {
            this.criteria = { ...this.emptyCriteria(), ...initial };
            this.selected = {};
            this.error = '';
            this.show = true;
            this.search();
        },

        close() {
            this.show = false;
        },

        resetCriteria() {
            this.criteria = this.emptyCriteria();
            this.search();
        },

        async search() {
            const seq = ++this.requestSeq;
            this.loading = true;
            this.error = '';
            try {
                const payload = {
                    ...this.criteria,
                    date_start: this.criteria.date_start || null,
                    date_end: this.criteria.date_end || null,
                };
                const { data } = await ApiService.sessionSearch.search(payload);
                if (seq !== this.requestSeq) return; // a newer search superseded this one
                const { date_range, ...facetLists } = data.facets;
                this.facets = facetLists;
                this.dateRange = date_range || { min: null, max: null };
                this.sessions = data.sessions;
                this.totalFiles = data.total_files;
                // Drop selections that no longer appear in the results
                const visible = new Set(data.sessions.map(s => s.session_id));
                const kept = {};
                for (const id of Object.keys(this.selected)) {
                    if (this.selected[id] && visible.has(id)) kept[id] = true;
                }
                this.selected = kept;
            } catch (e) {
                if (seq !== this.requestSeq) return;
                console.error('Session search failed:', e);
                this.error = `Search failed: ${e.response?.data?.detail || e.message}`;
            } finally {
                if (seq === this.requestSeq) this.loading = false;
            }
        },

        toggleRow(id) {
            this.selected = { ...this.selected, [id]: !this.selected[id] };
        },

        toggleAll(checked) {
            const next = {};
            if (checked) this.sessions.forEach(s => { next[s.session_id] = true; });
            this.selected = next;
        },

        frameSummary(s) {
            const order = [['LIGHT', 'L'], ['DARK', 'D'], ['FLAT', 'F'], ['BIAS', 'B']];
            const parts = order.filter(([k]) => s.frame_counts[k]).map(([k, a]) => `${s.frame_counts[k]}${a}`);
            Object.keys(s.frame_counts).forEach(k => {
                if (!order.some(([o]) => o === k)) parts.push(`${s.frame_counts[k]} ${k}`);
            });
            return parts.join(' · ');
        },

        formatDuration(sec) {
            if (!sec) return '—';
            const h = Math.floor(sec / 3600);
            const m = Math.round((sec % 3600) / 60);
            return h ? `${h}h ${m}m` : `${m}m`;
        },

        openSession(sessionId) {
            const ids = this.sessions.map(s => s.session_id);
            this.$root.$refs.sessionDetailModal.viewSessionDetails(sessionId, ids);
        },

        suggestedName() {
            const targets = this.criteria.objects.length
                ? this.criteria.objects
                : [...new Set(this.sessions.filter(s => this.selected[s.session_id]).flatMap(s => s.objects))];
            const parts = [];
            if (targets.length && targets.length <= 3) parts.push(targets.join('+'));
            if (this.criteria.filters.length && this.criteria.filters.length <= 4) {
                parts.push(this.criteria.filters.filter(f => f !== FACET_NONE_VALUE).join(''));
            }
            return parts.filter(Boolean).join(' ');
        },

        async addToProcessing(mode) {
            if (!this.selectedIds.length) return;
            this.busy = true;
            try {
                const payload = {
                    criteria: {
                        ...this.criteria,
                        date_start: this.criteria.date_start || null,
                        date_end: this.criteria.date_end || null,
                    },
                    session_ids: this.selectedIds,
                };
                const { data } = await ApiService.sessionSearch.fileIds(payload);
                if (!data.file_ids.length) {
                    alert('No matching files in the selected sessions.');
                    return;
                }
                const app = this.$root;
                const modals = app.$refs.processingModals;
                app.selectedFiles = data.file_ids;
                if (mode === 'new') {
                    modals.newSessionFromFiles = { name: this.suggestedName(), notes: '' };
                    modals.showAddToNewModal = true;
                } else {
                    await modals.loadExistingSessions();
                    modals.selectedExistingSession = '';
                    modals.showAddToExistingSessionModal = true;
                }
            } catch (e) {
                console.error('Failed to collect files:', e);
                alert(`Failed to collect files: ${e.response?.data?.detail || e.message}`);
            } finally {
                this.busy = false;
            }
        },
    },
};

window.SessionSearchModal = SessionSearchModal;

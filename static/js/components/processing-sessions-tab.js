/**
 * Processing Sets Tab Component
 */

const ProcessingSessionsTab = {
    components: { 'dash-switch': DashSwitch, 'dash-picture': DashPicture },

    data: () => ({ SessionPages, statuses: [['', 'All'], ...Object.entries(SESSION_STATUS).map(([value, { label }]) => [value, label])] }),

    template: `
        <div class="space-y-6">
            <!-- Processing Set Controls -->
            <div class="bg-white rounded-lg shadow p-4">
                <div class="flex flex-wrap items-center gap-3">
                    <h2 class="text-xl font-bold mr-auto">Processing Sets</h2>
                    <label class="flex items-center gap-2 text-sm text-gray-600">Target
                        <select v-model="$root.processingSessionTargetFilter" @change="$root.applyProcessingSessionFilters" class="dash-button">
                            <option value="">All targets</option>
                            <option v-for="target in targetOptions" :key="target.key" :value="target.key">{{ target.name }}</option>
                        </select>
                    </label>
                    <label class="flex items-center gap-2 text-sm text-gray-600">Set ID
                        <input v-model="$root.processingSessionIdFilter" type="search" placeholder="All or part" autocomplete="off" spellcheck="false"
                               class="dash-button" style="width: 13rem" @input="searchId">
                    </label>
                    <dash-switch v-model="$root.processingSessionStatusFilter" @update:model-value="$root.applyProcessingSessionFilters" :options="statuses" label="Status"></dash-switch>
                    <button type="button" @click="$root.$refs.sessionSearchModal.open()" class="dash-button">Find Imaging Sessions</button>
                    <button type="button" @click="$root.showCreateProcessingSessionModal()" class="dash-button primary">Create Set</button>
                </div>
            </div>

            <!-- Processing Sets List -->
            <div class="bg-white rounded-lg shadow">
                <div class="p-6">
                    <p v-if="!$root.processingSessionsKnown" class="text-center py-8 text-gray-500">Loading…</p>
                    <div v-else-if="processingSessions.length === 0" class="text-center py-8 text-gray-500">
                        <div class="text-6xl mb-4">📁</div>
                        <p class="text-lg">No processing sets found</p>
                        <p class="text-sm">{{ Object.values($root.processingSessionQueryParams()).some(Boolean) ? 'Try other filters' : 'Create your first processing set to get started' }}</p>
                    </div>
                    <div v-else class="space-y-4">
                        <div v-for="session in processingSessions" :key="session.id" @click="$root.viewProcessingSession(session.id, $root.processingSessionQueryParams())"
                             class="session-row bg-white rounded-lg shadow hover:shadow-md transition-shadow border border-gray-200">
                            <dash-picture :src="session.has_picture ? $root.thumbnail.processingSession(session.id) : null" :alt="'Image from ' + session.name"
                                          :empty="session.darks || session.bias || session.flats ? 'Calibration only' : 'No image'"></dash-picture>

                            <div class="session-facts">
                                <div class="flex flex-wrap items-center gap-2">
                                    <h3 class="font-semibold text-lg"><a class="hover:underline" :href="$root.processingSetAddress(session.id)" :target="SessionPages.tabOf('processing-set')" @click.stop>{{ session.name }}</a></h3>
                                    <span class="dash-pill" :style="status(session).style">{{ status(session).label }}</span>
                                    <a v-if="/^https?:/.test(session.astrobin_url)" :href="session.astrobin_url" target="_blank" rel="noopener" @click.stop
                                       class="text-sm text-blue-600 hover:underline">AstroBin ↗</a>
                                </div>
                                <p class="text-sm text-gray-600">{{ session.rigs.join(', ') || 'No lights' }} <span class="text-xs text-gray-500 font-mono">{{ session.id }}</span></p>
                                <dl class="session-stats">
                                    <div><dt>integration</dt><dd>{{ session.hours.toFixed(1) }} h</dd></div>
                                    <div><dt>lights</dt><dd>{{ session.lights }}</dd></div>
                                    <div><dt>imaging sessions</dt><dd>{{ session.imaging_sessions }}</dd></div>
                                    <div><dt>flats</dt><dd>{{ session.flats }}</dd></div>
                                    <div><dt>darks</dt><dd>{{ session.darks }}</dd></div>
                                    <div><dt>bias</dt><dd>{{ session.bias }}</dd></div>
                                    <div><dt>final files</dt><dd>{{ session.final_files }}</dd></div>
                                </dl>
                                <p class="text-sm text-gray-600 mt-2">{{ session.filters.map(f => f.name + ' ' + f.hours + ' h').join(' · ') }}</p>
                                <p class="text-sm text-gray-600">{{ about(session) }}</p>
                                <p v-if="session.notes" class="mt-2 text-sm text-gray-700 bg-gray-50 p-2 rounded">{{ session.notes }}</p>
                            </div>

                            <div class="session-buttons">
                                <button type="button" @click="openEditor(session.id, session.name, $event)" class="dash-button small">Edit Notes</button>
                                <button type="button" @click.stop="$root.findCalibrationFiles(session.id, session.name)" class="dash-button small">Find Calibration</button>
                                <button type="button" @click="runCalibrationScoring(session.id, session.name, $event)" class="dash-button small">Cal. Scoring</button>
                                <select class="dash-button small" aria-label="Update status" :value="session.status" @click.stop @change="updateStatus(session, $event.target.value)">
                                    <option v-for="[value, label] in statuses.slice(1)" :key="value" :value="value">{{ label }}</option>
                                </select>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Pagination -->
                <div v-if="processingSessions.length > 0" class="pagination-container">
                    <div class="flex items-center justify-between">
                        <div class="text-sm text-gray-700">
                            Showing {{ (processingSessionPagination.page - 1) * processingSessionPagination.limit + 1 }} to 
                            {{ Math.min(processingSessionPagination.page * processingSessionPagination.limit, processingSessionPagination.total) }} 
                            of {{ processingSessionPagination.total }} sessions
                        </div>
                        <div class="flex space-x-2">
                            <button @click="$root.prevProcessingSessionPage" :disabled="processingSessionPagination.page <= 1" class="pagination-button">
                                Previous
                            </button>
                            <span class="px-3 py-1 text-sm text-gray-700">
                                Page {{ processingSessionPagination.page }} of {{ processingSessionPagination.pages }}
                            </span>
                            <button @click="$root.nextProcessingSessionPage" :disabled="processingSessionPagination.page >= processingSessionPagination.pages" class="pagination-button">
                                Next
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `,
    
    methods: {
        ...ProcessingSessionsComponent.methods,

        // Waits for a pause in the typing
        searchId() {
            clearTimeout(this.idTimer);
            this.idTimer = setTimeout(() => this.$root.applyProcessingSessionFilters(), 300);
        },
        
        status(session) {
            return SESSION_STATUS[session.status] || { label: session.status };
        },

        async updateStatus(session, status) {
            try {
                await ApiService.processingSessions.updateStatus(session.id, { status });
                session.status = status;  // the lists take a moment to load again
                await window.refreshStats();
            } catch (error) {
                alert(`Failed to update status: ${error.response?.data?.detail || error.message}`);
            }
            this.$root.loadProcessingSessions();
        },

        about(session) {
            const targets = session.targets.map(t => t.name).join(', ') || session.objects.join(', ') || 'None specified';
            const { first_night: first, last_night: last } = session;
            const nights = !first ? '' : ` Imaged ${dashDate(first)}${last !== first ? ` to ${dashDate(last)}` : ''}.`;
            return `Objects: ${targets}.${nights} Created ${new Date(session.created_at).toLocaleDateString()}.`;
        },

        openEditor(sessionId, sessionName, event) {
            event.stopPropagation(); // Don't open the set's page
            const url = `/editor?session_id=${sessionId}&session_name=${encodeURIComponent(sessionName)}`;
            window.open(url, '_blank');
        },

        runCalibrationScoring(sessionId, sessionName, event) {
            event.stopPropagation();
            this.$root.$refs.calibrationScoringModal.runScoring(sessionId, sessionName);
        }
    },
    
    computed: {
        processingSessions() { return this.$root.processingSessions; },
        processingSessionPagination() { return this.$root.processingSessionPagination; },
        targetOptions() {
            return this.$root.targets.filter(t => t.processing_sessions.length)
                .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
        }
    }
};

window.ProcessingSessionsTab = ProcessingSessionsTab;
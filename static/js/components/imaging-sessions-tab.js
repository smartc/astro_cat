/**
 * Imaging Sessions Tab Component
 */

const ImagingSessionsTab = {
    components: { 'facet-select': FacetSelect },

    data() {
        return {
            facetDefs: [
                { key: 'objects', label: 'Target', all: 'All Targets' },
                { key: 'cameras', label: 'Camera', all: 'All Cameras' },
                { key: 'telescopes', label: 'Telescope', all: 'All Telescopes' },
                { key: 'filters', label: 'Filter', all: 'All Filters' },
                { key: 'frame_types', label: 'Frame Type', all: 'All Frame Types' },
            ],
        };
    },

    template: `
        <div class="space-y-6">
            <!-- Session Controls -->
            <div class="bg-white rounded-lg shadow p-4">
                <div class="flex justify-between items-center mb-4">
                    <h2 class="text-xl font-bold">Imaging Sessions</h2>
                    <div class="flex space-x-4 items-center">
                        <button @click="$root.$refs.sessionSearchModal.open()" class="btn btn-purple">🔎 Search Sessions</button>
                        <button @click="$root.resetImagingSessionFilters" class="btn btn-red">Reset Filters</button>
                    </div>
                </div>

                <!-- Session Filters (faceted: each list narrows to values valid for the other selections) -->
                <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
                    <facet-select v-for="facet in facetDefs" :key="facet.key"
                        :label="facet.label" :all-text="facet.all"
                        :options="imagingSessionFacets[facet.key] || []"
                        v-model="imagingSessionFilters[facet.key]"
                        @change="$root.applyImagingSessionFilters"></facet-select>
                    <div>
                        <label class="block text-xs font-medium text-gray-700 mb-1">Date From</label>
                        <input v-model="imagingSessionFilters.date_start" type="date" :min="imagingSessionDateRange.min" :max="imagingSessionDateRange.max" class="filter-input" @change="$root.applyImagingSessionFilters">
                    </div>
                    <div>
                        <label class="block text-xs font-medium text-gray-700 mb-1">Date To</label>
                        <input v-model="imagingSessionFilters.date_end" type="date" :min="imagingSessionDateRange.min" :max="imagingSessionDateRange.max" class="filter-input" @change="$root.applyImagingSessionFilters">
                    </div>
                </div>
                <div class="mt-2 text-xs text-gray-600">
                    <template v-if="imagingSessionDateRange.min">Data available {{ imagingSessionDateRange.min }} → {{ imagingSessionDateRange.max }}.</template>
                    A session is shown if it has files matching all selected values. Targets list light frames only.
                </div>
            </div>

            <!-- Sessions List -->
            <div class="bg-white rounded-lg shadow">
                <div class="p-6">
                    <div v-if="imagingSessions.length === 0" class="text-center py-8 text-gray-500">
                        <div class="text-6xl mb-4">📅</div>
                        <p class="text-lg">No imaging sessions found</p>
                        <p class="text-sm">Import or scan your FITS files to see sessions</p>
                    </div>
                    <div v-else class="space-y-4">
                        <div v-for="session in imagingSessions" :key="session.session_id" 
                            class="bg-white rounded-lg shadow hover:shadow-md transition-shadow p-4">
                            <div class="flex justify-between items-start">
                                <!-- Session Info (clickable) -->
                                <div @click="$root.viewSessionDetails(session.session_id)" class="flex-1 cursor-pointer">
                                    <h3 class="font-semibold text-lg">{{ session.session_date }}</h3>
                                    <p class="text-gray-600">{{ session.camera }} + {{ session.telescope }}</p>
                                    <p class="text-sm text-gray-500">{{ session.file_count }} files</p>
                                    <p class="text-sm text-gray-500" v-if="session.site_name">{{ session.site_name }}</p>
                                    <p class="text-xs text-gray-500 font-mono">{{ session.session_id }}</p>
                                    <p class="text-xs text-gray-500" v-if="session.observer">{{ session.observer }}</p>
                                    <div v-if="session.notes" class="mt-2 text-sm text-gray-700">
                                        {{ session.notes }}
                                    </div>
                                </div>
                                
                                <!-- Action Buttons -->
                                <div class="flex flex-col space-y-2 ml-4">
                                    <button @click="openImagingSessionEditor(session.session_id, session.session_date, session.telescope, $event)" class="btn btn-green text-sm">
                                        📝 Edit Notes
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                
                <!-- Sessions Pagination -->
                <div v-if="imagingSessions.length > 0" class="pagination-container">
                    <div class="flex items-center justify-between">
                        <div class="text-sm text-gray-700">
                            Showing {{ (imagingSessionPagination.page - 1) * imagingSessionPagination.limit + 1 }} to 
                            {{ Math.min(imagingSessionPagination.page * imagingSessionPagination.limit, imagingSessionPagination.total) }} 
                            of {{ imagingSessionPagination.total }} sessions
                        </div>
                        <div class="flex space-x-2">
                            <button @click="$root.prevImagingSessionPage" :disabled="imagingSessionPagination.page <= 1" class="pagination-button">
                                Previous
                            </button>
                            <span class="px-3 py-1 text-sm text-gray-700">
                                Page {{ imagingSessionPagination.page }} of {{ imagingSessionPagination.pages }}
                            </span>
                            <button @click="$root.nextImagingSessionPage" :disabled="imagingSessionPagination.page >= imagingSessionPagination.pages" class="pagination-button">
                                Next
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `,
    
    methods: {
        ...ImagingSessionsComponent.methods,
        
        openImagingSessionEditor(sessionId, sessionDate, telescope, event) {
            event.stopPropagation(); // Prevent detail modal from opening
            const sessionName = `${sessionDate} - ${telescope || 'Unknown'}`;
            const url = `/imaging-editor?session_id=${sessionId}&session_name=${encodeURIComponent(sessionName)}`;
            window.open(url, '_blank');
        }
    },
    
    computed: {
        imagingSessions() { return this.$root.imagingSessions; },
        imagingSessionPagination() { return this.$root.imagingSessionPagination; },
        imagingSessionFilters() { return this.$root.imagingSessionFilters; },
        imagingSessionFacets() { return this.$root.imagingSessionFacets; },
        imagingSessionDateRange() { return this.$root.imagingSessionDateRange; },
    }
};

window.ImagingSessionsTab = ImagingSessionsTab;

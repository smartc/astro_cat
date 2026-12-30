/**
 * Imaging Sessions Tab Component
 */

// How much of the light frames, of a session or one of its targets, is in processing sets
const lightsUse = (lights, used) => {
    if (!used) return { label: 'Not used', style: NOT_USED };
    if (used < lights) return { label: `Partly used: ${used} of ${lights} lights`, style: 'background: #dbeafe; color: #1e40af' };
    return { label: 'Used', style: 'background: #dcfce7; color: #166534' };
};

const ImagingSessionsTab = {
    components: { 'facet-select': FacetSelect, 'dash-switch': DashSwitch, 'dash-picture': DashPicture, 'session-sky': SessionSky },

    data() {
        return {
            facetDefs: [
                { key: 'objects', label: 'Target', all: 'All Targets' },
                { key: 'cameras', label: 'Camera', all: 'All Cameras' },
                { key: 'telescopes', label: 'Telescope', all: 'All Telescopes' },
                { key: 'filters', label: 'Filter', all: 'All Filters' },
                { key: 'frame_types', label: 'Frame Type', all: 'All Frame Types' },
            ],
            dashDate,
            NEW_DATA,
            SESSION_STATUS,
            picked: {},  // imaging sessions to add to a processing set, by ID
        };
    },

    template: `
        <div class="space-y-6">
            <!-- Session Controls -->
            <div class="bg-white rounded-lg shadow p-4">
                <div class="flex flex-wrap justify-between items-center gap-3 mb-4">
                    <h2 class="text-xl font-bold">Imaging Sessions</h2>
                    <div class="flex gap-3 items-center">
                        <button @click="$root.$refs.sessionSearchModal.open()" class="dash-button">Search Sessions</button>
                        <button @click="$root.resetImagingSessionFilters" class="dash-button">Reset Filters</button>
                    </div>
                </div>

                <!-- Session Filters (faceted: each list narrows to values valid for the other selections) -->
                <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3">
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
                    <div>
                        <label for="imaging-session-id" class="block text-xs font-medium text-gray-700 mb-1">Session ID</label>
                        <input id="imaging-session-id" v-model="imagingSessionFilters.id" type="search" placeholder="All or part" autocomplete="off" spellcheck="false"
                               class="filter-input" @input="searchId">
                    </div>
                </div>
                <div class="mt-2 text-xs text-gray-600">
                    <template v-if="imagingSessionDateRange.min">Data available {{ imagingSessionDateRange.min }} → {{ imagingSessionDateRange.max }}.</template>
                    A session is shown if it has files matching all selected values. Targets list light frames only.
                </div>
                <div class="flex flex-wrap items-center gap-3 mt-4 pt-4 border-t border-gray-200">
                    <span class="font-semibold text-sm">Used in processing</span>
                    <dash-switch v-model="imagingSessionFilters.used" @update:model-value="$root.applyImagingSessionFilters"
                                 :options="[['', 'All'], ['none', 'Not used'], ['part', 'Partly used'], ['all', 'Used']]" label="Used in processing"></dash-switch>
                    <span class="text-sm text-gray-600" aria-live="polite">{{ countText }}</span>
                </div>
            </div>

            <!-- Sessions List -->
            <div class="bg-white rounded-lg shadow">
                <div class="p-6">
                    <div v-if="imagingSessions.length === 0" class="text-center py-8 text-gray-500">
                        <div class="text-6xl mb-4">📅</div>
                        <p class="text-lg">No imaging sessions found</p>
                        <p class="text-sm">{{ $root.hasActiveImagingSessionFilters ? 'Try other filters' : 'Import or scan your FITS files to see sessions' }}</p>
                    </div>
                    <div v-else class="space-y-4">
                        <div v-for="session in imagingSessions" :key="session.session_id" @click="$root.viewSessionDetails(session.session_id)"
                             class="session-row bg-white rounded-lg shadow hover:shadow-md transition-shadow border border-gray-200" :class="{ picked: picked[session.session_id] }">
                            <dash-picture :src="session.targets.length ? $root.thumbnail.imagingSession(session.session_id, session.targets[0].key) : null"
                                          :alt="session.targets.length ? 'Light frame of ' + session.targets[0].name : ''"
                                          :empty="session.frames.LIGHT || !Object.keys(session.frames).length ? 'No image' : 'Calibration only'"></dash-picture>

                            <div class="session-facts">
                                <div class="flex flex-wrap items-center gap-2">
                                    <label v-if="session.lights" class="session-pick" title="Select" @click.stop>
                                        <input type="checkbox" :checked="!!picked[session.session_id]" :aria-label="'Select ' + dashDate(session.session_date) + ', ' + session.telescope" @change="pick([session], $event.target.checked)">
                                    </label>
                                    <h3 class="font-semibold text-lg">{{ dashDate(session.session_date) }}</h3>
                                    <span v-if="session.new_targets.length" class="dash-pill" :style="NEW_DATA.style" :title="'Not used yet: ' + session.new_targets.join(', ')">New data</span>
                                    <span v-if="use(session)" class="dash-pill" :style="use(session).style">{{ use(session).label }}</span>
                                </div>
                                <p class="text-sm text-gray-600">{{ session.telescope }} · {{ session.camera }}<template v-if="session.site_name"> · {{ session.site_name }}</template><template v-if="session.observer"> · {{ session.observer }}</template></p>
                                <p class="text-xs text-gray-500 font-mono">{{ session.session_id }}</p>
                                <dl class="session-stats">
                                    <div><dt>integration</dt><dd>{{ session.hours.toFixed(1) }} h</dd></div>
                                    <div><dt>lights</dt><dd>{{ session.lights }}</dd></div>
                                    <div><dt>flats</dt><dd>{{ session.frames.FLAT || 0 }}</dd></div>
                                    <div><dt>darks</dt><dd>{{ session.frames.DARK || 0 }}</dd></div>
                                    <div><dt>bias</dt><dd>{{ session.frames.BIAS || 0 }}</dd></div>
                                </dl>
                                <p class="text-sm text-gray-600 mt-2">{{ session.filters.map(f => f.name + ' ' + f.hours + ' h').join(' · ') }}</p>
                                <p v-if="session.sky.length" class="text-sm text-gray-600 mt-1">In the frame: {{ session.sky.slice(0, 3).join(', ') }}<template v-if="session.sky.length > 3"> + {{ session.sky.length - 3 }} more</template></p>
                                <p v-if="session.notes" class="mt-2 text-sm text-gray-700">{{ session.notes }}</p>
                                <div v-if="session.processing_sessions.length" class="flex flex-wrap items-center gap-2 mt-2 text-sm">
                                    <span class="text-gray-600">Used in</span>
                                    <button v-for="ps in session.processing_sessions" :key="ps.id" type="button" class="dash-button small" style="gap: 8px"
                                            @click.stop="$root.viewProcessingSession(ps.id)">{{ ps.name }}
                                        <span class="dash-pill" :style="SESSION_STATUS[ps.status]?.style">{{ SESSION_STATUS[ps.status]?.label || ps.status }}</span></button>
                                </div>
                            </div>

                            <session-sky v-if="session.lights" kind="imaging-session" :id="session.session_id"></session-sky>

                            <div class="session-buttons">
                                <button v-if="session.lights" type="button" class="dash-button small" @click.stop="addToSet([session])">Add to set</button>
                                <button v-for="target in session.targets" :key="target.key" type="button" class="dash-button small" title="Show on the sky map"
                                        @click.stop="$root.openSkyMap(target.key)">{{ target.name }}</button>
                                <button type="button" class="dash-button small" @click="openImagingSessionEditor(session.session_id, session.session_date, session.telescope, $event)">Edit Notes</button>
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

            <div v-if="pickedSessions.length" class="picked-bar" role="region" aria-label="Selected imaging sessions">
                <strong aria-live="polite">{{ pickedText }}</strong>
                <button v-if="unpicked.length" type="button" class="dash-button small" @click="pick(unpicked, true)">Select all on this page</button>
                <button type="button" class="dash-button small" @click="picked = {}">Clear</button>
                <button type="button" class="dash-button small primary" @click="addToSet(pickedSessions)">Add to processing set</button>
            </div>
        </div>
    `,
    
    methods: {
        ...ImagingSessionsComponent.methods,

        // Waits for a pause in the typing
        searchId() {
            clearTimeout(this.idTimer);
            this.idTimer = setTimeout(() => this.$root.applyImagingSessionFilters(), 300);
        },

        pick(sessions, on) {
            const picked = { ...this.picked };
            for (const s of sessions) {
                if (on) picked[s.session_id] = s;
                else delete picked[s.session_id];
            }
            this.picked = picked;
        },

        // Ticks what the cards show, which depends on the filters
        addToSet(sessions) {
            const picks = Object.fromEntries(sessions.map(s => [s.session_id, s.targets.map(t => t.key)]));
            this.$root.$refs.addToSetDialog.open(picks, this.imagingSessionFilters.filters.map(f => f === '__none__' ? 'No filter' : f), () => { this.picked = {}; });
        },

        use({ lights, used_lights: used, frames }) {
            if (lights) return lightsUse(lights, used);
            return frames.LIGHT || !Object.keys(frames).length ? null : { label: 'Calibration', style: 'background: #f3f4f6; color: #1f2937' };
        },

        openImagingSessionEditor(sessionId, sessionDate, telescope, event) {
            event.stopPropagation(); // Prevent detail modal from opening
            const sessionName = `${sessionDate} - ${telescope || 'Unknown'}`;
            const url = `/imaging-editor?session_id=${sessionId}&session_name=${encodeURIComponent(sessionName)}`;
            window.open(url, '_blank');
        }
    },
    
    computed: {
        pickedSessions() { return Object.values(this.picked); },
        unpicked() { return this.imagingSessions.filter(s => s.lights && !this.picked[s.session_id]); },
        pickedText() {
            const hours = this.pickedSessions.reduce((sum, s) => sum + s.hours, 0);
            return `${dashCount(this.pickedSessions.length, 'session')} selected, ${hours.toFixed(1)} h`;
        },
        countText() {
            const { all, unused } = this.$root.imagingSessionHours;
            return `${dashCount(this.imagingSessionPagination.total, 'session')}, ${Math.round(all).toLocaleString()} h, of which ${Math.round(unused).toLocaleString()} h not used`;
        },
        imagingSessions() { return this.$root.imagingSessions; },
        imagingSessionPagination() { return this.$root.imagingSessionPagination; },
        imagingSessionFilters() { return this.$root.imagingSessionFilters; },
        imagingSessionFacets() { return this.$root.imagingSessionFacets; },
        imagingSessionDateRange() { return this.$root.imagingSessionDateRange; },
    }
};

window.ImagingSessionsTab = ImagingSessionsTab;

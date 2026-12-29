// Imaging Sessions Component
// Handles imaging session list, faceted filtering, and pagination

const emptyImagingSessionFilters = () => ({
    id: '',
    date_start: '',
    date_end: '',
    objects: [],
    cameras: [],
    telescopes: [],
    filters: [],
    frame_types: [],
    used: '',
});

window.ImagingSessionsComponent = {
    data() {
        return {
            // Imaging Sessions
            imagingSessions: [],
            imagingSessionPagination: { page: 1, limit: 20, total: 0, pages: 0 },
            imagingSessionFilters: emptyImagingSessionFilters(),
            imagingSessionRequest: 0,
            imagingSessionHours: { all: 0, unused: 0 },
            // Facet options (narrowed by the other selections) from /api/session-search/facets
            imagingSessionFacets: {},
            imagingSessionDateRange: { min: null, max: null },
        };
    },

    computed: {
        hasActiveImagingSessionFilters() {
            const f = this.imagingSessionFilters;
            return f.id.trim() !== '' || f.date_start !== '' || f.date_end !== '' || f.used !== '' ||
                ['objects', 'cameras', 'telescopes', 'filters', 'frame_types'].some(k => f[k].length > 0);
        },
    },

    methods: {
        // ===================
        // Imaging Sessions Methods
        // ===================

        // Query params shared by the list and the detail-modal navigation id list
        imagingSessionQueryParams() {
            const f = this.imagingSessionFilters;
            const list = (k) => (f[k].length > 0 ? f[k].join(',') : undefined);
            return {
                id_contains: f.id.trim() || undefined,
                date_start: f.date_start || undefined,
                date_end: f.date_end || undefined,
                objects: list('objects'),
                cameras: list('cameras'),
                telescopes: list('telescopes'),
                filters: list('filters'),
                frame_types: list('frame_types'),
                used: f.used || undefined,
            };
        },

        async loadImagingSessions() {
            // A slow reply must not replace the list of a filter chosen after it
            const request = ++this.imagingSessionRequest;
            try {
                const params = {
                    page: this.imagingSessionPagination.page,
                    limit: this.imagingSessionPagination.limit,
                    ...this.imagingSessionQueryParams(),
                };
                const { used, id, ...f } = this.imagingSessionFilters;
                const facetCriteria = { ...f, date_start: f.date_start || null, date_end: f.date_end || null };

                const [response, facetResponse] = await Promise.all([
                    ApiService.imagingSessions.getAll(params),
                    ApiService.sessionSearch.facets(facetCriteria),
                ]);
                if (request !== this.imagingSessionRequest) return;
                this.imagingSessions = response.data.sessions;
                this.imagingSessionPagination = response.data.pagination;
                this.imagingSessionHours = { all: response.data.hours, unused: response.data.unused_hours };

                const { date_range, ...facetLists } = facetResponse.data.facets;
                this.imagingSessionFacets = facetLists;
                this.imagingSessionDateRange = date_range || { min: null, max: null };
            } catch (error) {
                console.error('Error loading imaging sessions:', error);
                this.errorMessage = 'Failed to load imaging sessions: ' + error.message;
            }
        },

        // Called whenever a filter changes: back to page 1 and reload
        applyImagingSessionFilters() {
            this.imagingSessionPagination.page = 1;
            this.loadImagingSessions();
        },

        prevImagingSessionPage() {
            if (this.imagingSessionPagination.page > 1) {
                this.imagingSessionPagination.page--;
                this.loadImagingSessions();
            }
        },

        nextImagingSessionPage() {
            if (this.imagingSessionPagination.page < this.imagingSessionPagination.pages) {
                this.imagingSessionPagination.page++;
                this.loadImagingSessions();
            }
        },

        resetImagingSessionFilters() {
            this.imagingSessionFilters = emptyImagingSessionFilters();
            this.applyImagingSessionFilters();
        },

        async viewSessionDetails(sessionId) {
            // Get all session IDs matching current filters for navigation
            try {
                const idsResponse = await ApiService.imagingSessions.getIds(this.imagingSessionQueryParams());
                const allSessionIds = idsResponse.data.session_ids;

                // Open modal with session IDs for navigation
                this.$refs.sessionDetailModal.viewSessionDetails(sessionId, allSessionIds);
            } catch (error) {
                console.error('Error loading session IDs for navigation:', error);
                // Fallback: just show current session without navigation
                this.$refs.sessionDetailModal.viewSessionDetails(sessionId, [sessionId]);
            }
        },

    }
};

// Export for use in main app
if (typeof module !== 'undefined' && module.exports) {
    module.exports = window.ImagingSessionsComponent;
}

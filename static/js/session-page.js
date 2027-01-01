/**
 * The page of one imaging session or one processing set, chosen by the address.
 * The ID and the filters of the list it was opened from are in the address too.
 */
const pageKind = window.location.pathname.slice(1);
const isSet = pageKind === 'processing-set';

// So that a page opened in another way is used for the next one too
window.name = SessionPages.tabOf(pageKind);
window.refreshStats = async () => SessionPages.changed();

Vue.createApp({
    components: {
        'app-header': AppHeader,
        'app-footer': AppFooter,
        'session-details': isSet ? ProcessingSetPage : ImagingSessionPage,
        'calibration-modal': CalibrationModalComponent,
        'calibration-scoring-modal': CalibrationScoringModal,
        'processing-session-modals': ProcessingSessionModals,
        'delete-session-dialog': DeleteSessionDialog,
    },

    data: () => ({
        activeTab: isSet ? 'processing-sessions' : 'imaging-sessions',  // marked in the header
        selectedFiles: [],
        pictureVersion: 0,
        ids: [],
    }),

    computed: {
        thumbnail() { return thumbnailAddresses(this.pictureVersion); },
    },

    async mounted() {
        window.addEventListener('popstate', () => this.show(this.address().id));
        SessionPages.onChange(({ picture }) => {
            if (picture) this.pictureVersion++;
            this.refreshPage();
        });
        this.show(this.address().id);
        const { id, ...list } = this.address();
        try {
            this.ids = (await ApiService[isSet ? 'processingSessions' : 'imagingSessions'].getIds(list)).data.session_ids;
        } catch (error) {
            console.error('Error loading the list for the previous and next buttons:', error);
        }
    },

    methods: {
        address() { return Object.fromEntries(new URLSearchParams(window.location.search)); },

        show(id) {
            window.scrollTo(0, 0);
            this.$refs.page.show(id);
        },

        // The previous or next one, without loading the page again
        goTo(id) {
            const { id: current, ...list } = this.address();
            window.history.pushState(null, '', SessionPages.address(pageKind, id, list));
            this.show(id);
        },

        // After a change by a dialog or in another tab
        refreshPage() { this.$refs.page.refresh(); },

        // The lists are in other tabs
        loadImagingSessions() { SessionPages.changed(); },
        loadProcessingSessions() { SessionPages.changed(); },

        clearSelection() { this.selectedFiles = []; },

        findCalibrationFiles(id, name) { this.$refs.calibrationModal.findCalibrationFiles(id, name); },
    },
}).mount('#app');

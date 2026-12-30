// FITS Cataloger Vue.js Application - Fully Refactored with Navigation

window.refreshStats = async function() {
    const app = window.vueApp;
    if (app) {
        await app.loadStats();
    }
};

const { createApp } = Vue;

createApp({
    components: {
        'dashboard-tab': DashboardTab,
        'sky-map-tab': SkyMapTab,
        'targets-tab': TargetsTab,
        'planner-tab': PlannerTab,
        'files-tab': FilesTab,
        'imaging-sessions-tab': ImagingSessionsTab,
        'processing-sessions-tab': ProcessingSessionsTab,
        'operations-tab': OperationsTab,
        'equipment-tab': EquipmentTab,
        'configuration-tab': ConfigurationTab,
        'account-tab': AccountTab,
        'imaging-session-detail-modal': ImagingSessionDetailModal,
        'calibration-modal': CalibrationModalComponent,
        'delete-session-dialog': DeleteSessionDialog,
        'add-to-set-dialog': AddToSetDialog,
        'processing-session-details-modal': ProcessingSessionDetailsModal,
        'calibration-scoring-modal': CalibrationScoringModal,
        'processing-session-modals': ProcessingSessionModals,
        'session-search-modal': SessionSearchModal,
        'app-header': AppHeader,
        'app-footer': AppFooter,
    },
    
    data() {
        return {
            // Core UI State
            activeTab: 'dashboard',
            menuOpen: false,
            loading: false,
            errorMessage: '',
            warnings: [],
            appVersion: 'loading...',
            
            // Tab navigation
            tabs: ['dashboard', 'files', 'imaging-sessions', 'processing-sessions', 'operations', 'equipment', 'configuration', 'account', 'sky-map', 'targets', 'planner'],
            keyboardHandler: null,
            popstateHandler: null,
            
            // Dashboard Data
            stats: {},
            targets: [],
            imagingHistory: null,
            overviewKey: '',
            skySelected: null,
            skyFull: false,
            // A target that another page opened the planner for
            plannerTarget: null,
            // Changes when a session's picture does, so it is fetched again
            pictureVersion: 0,
            
            // Operations State
            activeOperation: null,
            operationStatus: null,
            operationPolling: null,
            
            // Import Component Data
            ...FilesBrowserComponent.data(),
            ...ImagingSessionsComponent.data(),
            ...ProcessingSessionsComponent.data(),
        };
    },
    
    computed: {
        ...FilesBrowserComponent.computed,
        ...ImagingSessionsComponent.computed,

        // Addresses of the thumbnails
        thumbnail() {
            const v = this.pictureVersion;
            const session = id => encodeURIComponent(id);
            return {
                target: key => `/api/thumbnails/target?name=${encodeURIComponent(key)}&v=${v}`,
                imagingSession: (id, target) => `/api/thumbnails/imaging-session/${session(id)}?target=${encodeURIComponent(target)}`,
                processingSession: id => `/api/thumbnails/processing-session/${session(id)}?v=${v}`,
                finalImage: (id, file) => `/api/thumbnails/processing-session/${session(id)}?file=${encodeURIComponent(file)}`,
            };
        },
    },
    
    methods: {
        // ===================
        // Menu Navigation
        // ===================
        
        navigateTo(tab) {
            this.changeTab(tab);
            this.menuOpen = false;
        },
        
        changeTab(tab) {
            if (this.activeTab === tab) return;
            
            this.activeTab = tab;
            if (tab !== 'sky-map') this.skyFull = false;
            window.scrollTo(0, 0);
            
            // Update browser history
            const url = new URL(window.location);
            url.searchParams.set('tab', tab);
            window.history.pushState({ tab }, '', url);
            
            // Load data for specific tabs when navigated to
            if (tab === 'files' && this.files.length === 0) {
                this.loadFiles();
            } else if (tab === 'imaging-sessions') {
                this.loadImagingSessions();
            } else if (tab === 'processing-sessions') {
                this.loadProcessingSessions();
            }
        },
        
        // Opens the sky map, with a target selected if given
        openSkyMap(target = null, full = false) {
            this.changeTab('sky-map');
            this.skySelected = target;
            this.skyFull = full;
        },

        openPlanner(target) {
            this.plannerTarget = target;
            this.changeTab('planner');
        },

        showImagingSessionsOf(target) {
            this.imagingSessionFilters = { ...emptyImagingSessionFilters(), objects: [target] };
            this.imagingSessionPagination.page = 1;
            this.changeTab('imaging-sessions');
        },
        
        openDatabaseBrowser() {
            window.location.href = '/database-viewer';
            this.menuOpen = false;
        },
        
        // ===================
        // Core Methods
        // ===================
        
        async loadStats() {
            try {
                this.loading = true;
                const response = await ApiService.stats.getStats();
                this.stats = response.data;
                // Targets and hours only change along with these
                const { total_files, imaging_sessions, processing_sessions, staged_files } = this.stats;
                const key = JSON.stringify([total_files, imaging_sessions, processing_sessions, staged_files]);
                if (key !== this.overviewKey) {
                    await this.loadOverview();
                    this.overviewKey = key;
                }
            } catch (error) {
                console.error('Error loading stats:', error);
                this.errorMessage = 'Failed to load statistics: ' + error.message;
            } finally {
                this.loading = false;
            }
        },
        
        async loadOverview() {
            const [targets, history] = await Promise.all([ApiService.overview.getTargets(), ApiService.overview.getHistory()]);
            this.targets = targets.data.targets;
            this.imagingHistory = history.data;
        },
        
        async loadFilterOptions() {
            try {
                const response = await ApiService.files.getFilterOptions();
                this.filterOptions = response.data;
            } catch (error) {
                console.error('Error loading filter options:', error);
            }
        },
        
        // ===================
        // Utility Methods
        // ===================
        
        getFrameTypeClass(frameType) {
            const classes = {
                'LIGHT': 'bg-blue-100 text-blue-800',
                'DARK': 'bg-gray-100 text-gray-800',
                'FLAT': 'bg-yellow-100 text-yellow-800',
                'BIAS': 'bg-purple-100 text-purple-800'
            };
            return classes[frameType] || 'bg-gray-100 text-gray-800';
        },
        
        getProcessingStatusClass(status) {
            const classes = {
                'not_started': 'bg-gray-100 text-gray-800',
                'in_progress': 'bg-blue-100 text-blue-800',
                'complete': 'bg-green-100 text-green-800'
            };
            return classes[status] || 'bg-gray-100 text-gray-800';
        },
        
        formatProcessingStatus(status) {
            const labels = {
                'not_started': 'Not Started',
                'in_progress': 'In Progress',
                'complete': 'Complete'
            };
            return labels[status] || status;
        },
        
        formatDate(dateString) {
            if (!dateString) return 'N/A';
            return new Date(dateString).toLocaleDateString();
        },
        
        formatDateTime(dateString) {
            if (!dateString) return 'N/A';
            return new Date(dateString).toLocaleString();
        },
        
        // ===================
        // Modal Interaction Methods
        // ===================
        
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
        
        findCalibrationFiles(sessionId, sessionName) {
            this.$refs.calibrationModal.findCalibrationFiles(sessionId, sessionName);
        },
        
        viewProcessingSession(sessionId) {
            this.$refs.processingDetailsModal.viewProcessingSession(sessionId);
        },
        
        showCreateProcessingSessionModal() {
            this.$refs.processingModals.showCreateProcessingSessionModal();
        },
        
        addToNewSession() {
            this.$refs.processingModals.addToNewSession();
        },
        
        async showAddToExistingModal() {
            await this.$refs.processingModals.showAddToExistingModal();
        },
        
        // ===================
        // Operations Methods
        // ===================
        
        async startOperation(operationType) {
            try {
                this.loading = true;
                this.errorMessage = '';
                
                let response;
                if (operationType === 'scan') {
                    response = await ApiService.operations.startScan();
                } else if (operationType === 'validate') {
                    response = await ApiService.operations.startValidate();
                } else if (operationType === 'organize') {
                    response = await ApiService.operations.startOrganize();
                } else if (operationType === 'migrate') {
                    response = await ApiService.operations.startMigrate();
                }
                
                this.activeOperation = operationType;
                this.operationStatus = response.data;
                this.pollOperationStatus();
                
            } catch (error) {
                console.error('Error starting operation:', error);
                this.errorMessage = `Failed to start ${operationType}: ${error.response?.data?.detail || error.message}`;
            } finally {
                this.loading = false;
            }
        },
        
        async checkOperationStatus() {
            if (!this.operationStatus?.task_id) return;
            
            try {
                const response = await ApiService.operations.getStatus(this.operationStatus.task_id);
                this.operationStatus = response.data;
                
                if (this.operationStatus.status === 'completed' || 
                    this.operationStatus.status === 'error') {

                    if (window.operationsTabInstance) {
                        window.operationsTabInstance.onOperationCompleted(
                            this.activeOperation,
                            this.operationStatus
                        );
                    }

                    clearInterval(this.operationPolling);
                    this.operationPolling = null;
                    this.activeOperation = null;
                    
                    await this.loadStats();
                    
                    if (this.operationStatus.status === 'completed') {
                        if (this.activeTab === 'files') {
                            await this.loadFiles();
                        } else if (this.activeTab === 'imaging-sessions') {
                            await this.loadImagingSessions();
                        }
                    }
                }
            } catch (error) {
                console.error('Error checking operation status:', error);
            }
        },
        
        pollOperationStatus() {
            if (this.operationPolling) {
                clearInterval(this.operationPolling);
            }
            
            this.operationPolling = setInterval(async () => {
                await this.checkOperationStatus();
            }, 2000);
        },
        
        stopOperationPolling() {
            if (this.operationPolling) {
                clearInterval(this.operationPolling);
                this.operationPolling = null;
            }
        },
        
        clearOperation() {
            this.stopOperationPolling();
            this.activeOperation = null;
            this.operationStatus = null;
        },
        
        // ===================
        // Import Component Methods
        // ===================
        
        ...FilesBrowserComponent.methods,
        ...ImagingSessionsComponent.methods,
        ...ProcessingSessionsComponent.methods,
    },
    
    async mounted() {        
        // Initialize from URL if present
        const urlParams = new URLSearchParams(window.location.search);
        const urlTab = urlParams.get('tab');
        if (urlTab && this.tabs.includes(urlTab)) {
            this.activeTab = urlTab;
        }
        

        // Store bound handlers
        this.keyboardHandler = (e) => {
            if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) {
                return;
            }
                        
            if (e.altKey && e.key >= '1' && e.key <= '8') {
                e.preventDefault();
                e.stopPropagation();
                const tabIndex = parseInt(e.key) - 1;
                if (this.tabs[tabIndex]) {
                    this.changeTab(this.tabs[tabIndex]);
                }
                return;
            }
            
            if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                e.preventDefault();
                e.stopPropagation();
                const currentIndex = this.tabs.indexOf(this.activeTab);
                if (e.key === 'ArrowLeft') {
                    const prevIndex = currentIndex > 0 ? currentIndex - 1 : this.tabs.length - 1;
                    this.changeTab(this.tabs[prevIndex]);
                } else {
                    const nextIndex = (currentIndex + 1) % this.tabs.length;
                    this.changeTab(this.tabs[nextIndex]);
                }
                return;
            }
        };
        
        this.popstateHandler = (e) => {
            if (e.state && e.state.tab) {
                this.activeTab = e.state.tab;
                this.skyFull = false;
            } else {
                const urlParams = new URLSearchParams(window.location.search);
                const urlTab = urlParams.get('tab');
                if (urlTab && this.tabs.includes(urlTab)) {
                    this.activeTab = urlTab;
                }
            }
        };
        
        window.addEventListener('keydown', this.keyboardHandler);
        window.addEventListener('popstate', this.popstateHandler);
        
        document.addEventListener('click', (e) => {
            if (this.menuOpen && !e.target.closest('header')) {
                this.menuOpen = false;
            }
            
            const isDropdownButton = e.target.closest('.filter-button');
            if (!isDropdownButton) {
                this.activeFilter = null;
            }
        });

        axios.get('/api/warnings').then(response => { this.warnings = response.data; })
            .catch(error => console.error('Error loading warnings:', error));

        await this.loadFilterOptions();
        await this.loadStats();
        await this.loadFiles();
        await this.loadImagingSessions();
        await this.loadProcessingSessions();

        window.vueApp = this;
        
        this.statsRefreshInterval = setInterval(() => {
            this.loadStats();
        }, 30000);

        // Load version
        try {
            const response = await axios.get('/api/version');
            this.appVersion = response.data.version;
        } catch (error) {
            console.error('Error loading version:', error);
            this.appVersion = 'unknown';
        }
    },
    
    beforeUnmount() {
        if (this.keyboardHandler) {
            window.removeEventListener('keydown', this.keyboardHandler);
        }
        if (this.popstateHandler) {
            window.removeEventListener('popstate', this.popstateHandler);
        }
        if (this.statsRefreshInterval) {
            clearInterval(this.statsRefreshInterval);
        }
        if (this.operationPolling) {
            clearInterval(this.operationPolling);
        }
    }
}).mount('#app');
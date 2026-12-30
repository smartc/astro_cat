/**
 * Processing Sets Component
 * Handles processing set list and operations (not modals)
 */

const ProcessingSessionsComponent = {
    data() {
        return {
            // Processing Sets Data
            processingSessions: [],
            processingSessionPagination: { page: 1, limit: 20, total: 0, pages: 0 },
            processingSessionStatusFilter: '',
            processingSessionTargetFilter: '',
            processingSessionIdFilter: '',
            processingSessionRequest: 0,
        };
    },
    
    methods: {
        // ==================
        // Loading Methods
        // ==================
        
        // Query params shared by the list and the detail-modal navigation id list
        processingSessionQueryParams() {
            return {
                status: this.processingSessionStatusFilter || undefined,
                target: this.processingSessionTargetFilter || undefined,
                id_contains: this.processingSessionIdFilter.trim() || undefined,
            };
        },

        // Called whenever a filter changes: back to page 1 and reload
        applyProcessingSessionFilters() {
            this.processingSessionPagination.page = 1;
            this.loadProcessingSessions();
        },

        async loadProcessingSessions() {
            const request = ++this.processingSessionRequest;
            try {
                this.loading = true;
                
                const params = {
                    page: this.processingSessionPagination.page,
                    limit: this.processingSessionPagination.limit,
                    ...this.processingSessionQueryParams(),
                };
                
                const response = await ApiService.processingSessions.getAll(params);
                if (request !== this.processingSessionRequest) return;
                this.processingSessions = response.data.sessions;
                this.processingSessionPagination.total = response.data.pagination.total;
                this.processingSessionPagination.pages = response.data.pagination.pages;
                
            } catch (error) {
                console.error('Error loading processing sets:', error);
                this.errorMessage = 'Failed to load processing sets';
            } finally {
                this.loading = false;
            }
        },
        
        // ==================
        // CRUD Operations
        // ==================
        
        // async updateProcessingSessionStatus(sessionId) {
        //     try {
        //         const statuses = ['not_started', 'in_progress', 'complete'];
        //         const statusLabels = ['Not Started', 'In Progress', 'Complete'];
                
        //         const choice = prompt(
        //             'Select new status:\n\n' +
        //             '1. Not Started\n' + 
        //             '2. In Progress\n' + 
        //             '3. Complete\n\n' +
        //             'Enter number (1-3):'
        //         );
                
        //         if (!choice) return;
                
        //         const index = parseInt(choice) - 1;
        //         if (index < 0 || index >= statuses.length) {
        //             this.errorMessage = 'Invalid status selection';
        //             return;
        //         }
                
        //         const newStatus = statuses[index];
        //         const notes = prompt('Add notes (optional):');
                
        //         const payload = {
        //             status: newStatus,
        //             notes: notes || null
        //         };
                
        //         await ApiService.processingSessions.updateStatus(sessionId, payload);
                
        //         this.loadProcessingSessions();
        //         alert(`Status updated to: ${statusLabels[index]}`);
                
        //         // REFRESH STATS AFTER STATUS UPDATE
        //         await window.refreshStats();

        //     } catch (error) {
        //         console.error('Error updating processing set status:', error);
        //         this.errorMessage = `Failed to update status: ${error.response?.data?.detail || error.message}`;
        //     }
        // },
        
        async viewProcessingSession(sessionId) {
            // Get all session IDs matching current filters for navigation
            try {
                const idsResponse = await ApiService.processingSessions.getIds(this.processingSessionQueryParams());
                const allSessionIds = idsResponse.data.session_ids;
                
                // Open modal with session IDs for navigation
                this.$refs.processingDetailsModal.viewProcessingSession(sessionId, allSessionIds);
            } catch (error) {
                console.error('Error loading session IDs for navigation:', error);
                // Fallback: just show current session without navigation
                this.$refs.processingDetailsModal.viewProcessingSession(sessionId, [sessionId]);
            }
        },
        
        // ==================
        // Pagination
        // ==================
        
        nextProcessingSessionPage() {
            if (this.processingSessionPagination.page < this.processingSessionPagination.pages) {
                this.processingSessionPagination.page++;
                this.loadProcessingSessions();
            }
        },
        
        prevProcessingSessionPage() {
            if (this.processingSessionPagination.page > 1) {
                this.processingSessionPagination.page--;
                this.loadProcessingSessions();
            }
        }
    }
};

// Export for use in main app
window.ProcessingSessionsComponent = ProcessingSessionsComponent;
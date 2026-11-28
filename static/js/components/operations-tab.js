/**
 * Operations Tab Component - Enhanced with Event-Based Operation Tracking
 */

const OperationsTab = {
    components: {
        'review-queue-panel': window.ReviewQueuePanel,
    },

    template: `
        <div class="space-y-6">
            <!-- Review Queue -->
            <review-queue-panel @fix-applied="onFixApplied"></review-queue-panel>

            <!-- Main Operations -->
            <div class="bg-white rounded-lg shadow p-6">
                <h2 class="text-xl font-bold mb-4">File Operations</h2>
                <p class="text-gray-600 mb-6">Manage file operations and migrations</p>
                
                <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <button @click="startOperation('scan')" class="operation-button bg-blue-500 hover:bg-blue-600">
                        <div class="text-center">
                            <div class="text-2xl mb-2">🔍</div>
                            <div>Scan Quarantine</div>
                            <div class="text-sm opacity-75">Find new FITS files</div>
                        </div>
                    </button>
                    <button @click="startOperation('validate')" class="operation-button bg-green-500 hover:bg-green-600">
                        <div class="text-center">
                            <div class="text-2xl mb-2">✓</div>
                            <div>Run Validation</div>
                            <div class="text-sm opacity-75">Score files for migration</div>
                        </div>
                    </button>
                    <button @click="startOperation('migrate')" class="operation-button bg-purple-500 hover:bg-purple-600">
                        <div class="text-center">
                            <div class="text-2xl mb-2">📁</div>
                            <div>Migrate Files</div>
                            <div class="text-sm opacity-75">Move files to library</div>
                        </div>
                    </button>
                </div>
            </div>

            <!-- Cleanup Operations -->
            <div class="bg-white rounded-lg shadow p-6">
                <h2 class="text-xl font-bold mb-4">Cleanup Operations</h2>
                <p class="text-gray-600 mb-6">Remove duplicate, bad, and missing files</p>
                
                <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <!-- Duplicates -->
                    <div class="border rounded-lg p-4">
                        <div class="flex items-center justify-between mb-3">
                            <h3 class="font-semibold text-gray-700">Duplicate Files</h3>
                            <span class="text-2xl font-bold text-orange-600">
                                {{ (stats.cleanup && stats.cleanup.duplicates) || 0 }}
                            </span>
                        </div>
                        <p class="text-sm text-gray-500 mb-3">Files in quarantine/Duplicates</p>
                        <button 
                            @click="cleanupDuplicates"
                            :disabled="!(stats.cleanup && stats.cleanup.duplicates > 0)"
                            class="w-full text-white px-4 py-2 rounded transition"
                            :style="(stats.cleanup && stats.cleanup.duplicates > 0) ? 'background-color: #f97316' : 'background-color: #d1d5db; cursor: not-allowed'">
                            Delete Duplicates
                        </button>
                    </div>
                    
                    <!-- Bad Files -->
                    <div class="border rounded-lg p-4">
                        <div class="flex items-center justify-between mb-3">
                            <h3 class="font-semibold text-gray-700">Bad Files</h3>
                            <span class="text-2xl font-bold text-red-600">
                                {{ (stats.cleanup && stats.cleanup.bad_files) || 0 }}
                            </span>
                        </div>
                        <p class="text-sm text-gray-500 mb-3">Files in quarantine/Bad</p>
                        <button 
                            @click="cleanupBadFiles"
                            :disabled="!(stats.cleanup && stats.cleanup.bad_files > 0)"
                            class="w-full text-white px-4 py-2 rounded transition"
                            :style="(stats.cleanup && stats.cleanup.bad_files > 0) ? 'background-color: #ef4444' : 'background-color: #d1d5db; cursor: not-allowed'">
                            Delete Bad Files
                        </button>
                    </div>
                    
                    <!-- Missing Files -->
                    <div class="border rounded-lg p-4">
                        <div class="flex items-center justify-between mb-3">
                            <h3 class="font-semibold text-gray-700">Missing Files</h3>
                            <span class="text-2xl font-bold text-gray-600">
                                {{ (stats.cleanup && stats.cleanup.missing_files) || 0 }}
                            </span>
                        </div>
                        <p class="text-sm text-gray-500 mb-3">DB records, files not found</p>
                        <button 
                            @click="removeMissingFiles"
                            :disabled="!(stats.cleanup && stats.cleanup.missing_files > 0)"
                            class="w-full text-white px-4 py-2 rounded transition"
                            :style="(stats.cleanup && stats.cleanup.missing_files > 0) ? 'background-color: #6b7280' : 'background-color: #d1d5db; cursor: not-allowed'">
                            Remove from DB
                        </button>
                    </div>
                </div>
            </div>

            <!-- Cleanup Orphans Section -->
            <div class="bg-white rounded-lg shadow-md p-6">
                <h3 class="text-lg font-semibold mb-4">Clean Up Orphaned Records</h3>

                <div v-if="orphans && orphans.counts.total > 0" class="mb-4 p-4 bg-yellow-50 rounded-lg space-y-3">
                    <div class="text-sm font-medium text-yellow-800">Orphaned Records Found:</div>
                    <ul class="text-sm text-yellow-700 space-y-1">
                        <li v-if="orphans.counts.imaging_sessions > 0">
                            {{ orphans.counts.imaging_sessions }} imaging session(s) with no files
                        </li>
                        <li v-if="orphans.counts.processing_session_files > 0">
                            {{ orphans.counts.processing_session_files }} processing file link(s) to missing file records:
                            {{ orphans.counts.relinkable_ps_files }} repairable,
                            {{ orphans.counts.unrecoverable_ps_files }} unrecoverable
                            <button v-if="orphans.counts.relinkable_ps_files > 0"
                                    @click="relinkOrphans" :disabled="orphanBusy"
                                    class="ml-2 px-2 py-0.5 text-xs border border-yellow-400 rounded hover:bg-yellow-100">
                                Repair links
                            </button>
                        </li>
                    </ul>

                    <div v-if="orphans.processing_sessions.length > 0">
                        <div class="text-sm text-yellow-700 mb-1">
                            {{ orphans.processing_sessions.length }} processing session(s) with no files.
                            Adopt any you created on purpose (e.g. legacy projects) so they are kept:
                        </div>
                        <table class="w-full text-xs text-left">
                            <tbody>
                                <tr v-for="ps in orphans.processing_sessions" :key="ps.id" class="border-b border-yellow-100">
                                    <td class="py-1 pr-2 font-medium text-gray-700">{{ ps.name }}</td>
                                    <td class="py-1 pr-2 font-mono text-gray-500">{{ ps.id }}</td>
                                    <td class="py-1 pr-2 text-gray-500">{{ ps.status }}</td>
                                    <td class="py-1 text-right">
                                        <button @click="adoptSession(ps)" :disabled="orphanBusy"
                                                class="px-2 py-0.5 text-xs border border-gray-300 rounded hover:bg-white">
                                            Adopt
                                        </button>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>
                <div v-else-if="orphans" class="mb-4 text-sm text-green-700">✓ No orphaned records</div>
                <div v-if="orphanMessage" class="mb-4 text-sm text-green-700 bg-green-50 border border-green-200 rounded px-3 py-2">
                    ✓ {{ orphanMessage }}
                </div>

                <p class="text-gray-600 mb-4">
                    Remove database records that no longer have associated files.
                    <span v-if="orphans && orphans.counts.adopted_processing_sessions > 0" class="text-gray-500">
                        {{ orphans.counts.adopted_processing_sessions }} adopted processing session(s) are always kept.
                    </span>
                </p>

                <button 
                    @click="startCleanup" 
                    :disabled="operationInProgress || orphanBusy || !orphans || orphans.counts.total === 0"
                    class="btn btn-yellow">
                    <svg class="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path>
                    </svg>
                    Clean Up Orphans
                </button>
            </div>

            <!-- Operation Status -->
            <div v-if="activeOperation && operationStatus" class="bg-white rounded-lg shadow p-6">
                <h2 class="text-xl font-bold mb-4">Operation Status</h2>
                
                <div class="space-y-4">
                    <div class="flex items-center justify-between">
                        <div>
                            <h3 class="font-semibold text-lg capitalize">{{ activeOperation }}</h3>
                            <p class="text-sm text-gray-600">{{ operationStatus.message }}</p>
                        </div>
                        <button 
                            @click="clearOperation" 
                            class="px-4 py-2 bg-gray-200 hover:bg-gray-300 rounded transition">
                            Clear
                        </button>
                    </div>
                    
                    <div class="space-y-2">
                        <div class="flex justify-between text-sm">
                            <span class="font-medium capitalize">{{ operationStatus.status }}</span>
                            <span>{{ operationStatus.progress || 0 }}%</span>
                        </div>
                        <div class="w-full bg-gray-200 rounded-full h-4">
                            <div class="bg-blue-600 h-4 rounded-full transition-all duration-300" 
                                 :style="'width: ' + (operationStatus.progress || 0) + '%'"></div>
                        </div>
                        <p class="text-xs text-gray-500 mt-1">{{ operationStatus.progress || 0 }}%</p>
                    </div>
                    
                    <!-- Results for completed operations -->
                    <div v-if="operationStatus.status === 'completed' && operationStatus.results" class="mt-3">
                        <div class="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                            <div v-if="operationStatus.results.added !== undefined" class="bg-green-50 p-2 rounded">
                                <div class="font-semibold text-green-700">{{ operationStatus.results.added }}</div>
                                <div class="text-green-600">Added</div>
                            </div>
                            <div v-if="operationStatus.results.duplicates !== undefined" class="bg-yellow-50 p-2 rounded">
                                <div class="font-semibold text-yellow-700">{{ operationStatus.results.duplicates }}</div>
                                <div class="text-yellow-600">Duplicates</div>
                            </div>
                            <div v-if="operationStatus.results.moved !== undefined" class="bg-blue-50 p-2 rounded">
                                <div class="font-semibold text-blue-700">{{ operationStatus.results.moved }}</div>
                                <div class="text-blue-600">Moved</div>
                            </div>
                            <div v-if="operationStatus.results.errors !== undefined" class="bg-red-50 p-2 rounded">
                                <div class="font-semibold text-red-700">{{ operationStatus.results.errors }}</div>
                                <div class="text-red-600">Errors</div>
                            </div>
                            <div v-if="operationStatus.results.sessions !== undefined" class="bg-blue-50 p-2 rounded">
                                <div class="font-semibold text-blue-700">{{ operationStatus.results.sessions }}</div>
                                <div class="text-blue-600">Sessions</div>
                            </div>
                            <div v-if="operationStatus.results.auto_migrate !== undefined" class="bg-green-50 p-2 rounded">
                                <div class="font-semibold text-green-700">{{ operationStatus.results.auto_migrate }}</div>
                                <div class="text-green-600">Auto-migrate</div>
                            </div>
                            <div v-if="operationStatus.results.needs_review !== undefined" class="bg-yellow-50 p-2 rounded">
                                <div class="font-semibold text-yellow-700">{{ operationStatus.results.needs_review }}</div>
                                <div class="text-yellow-600">Needs Review</div>
                            </div>
                            <div v-if="operationStatus.results.manual_only !== undefined" class="bg-red-50 p-2 rounded">
                                <div class="font-semibold text-red-700">{{ operationStatus.results.manual_only }}</div>
                                <div class="text-red-600">Manual Only</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Recent Operations Log -->
            <div class="bg-white rounded-lg shadow p-6">
                <div class="flex items-center justify-between mb-4">
                    <h2 class="text-xl font-bold">Recent Operations</h2>
                    <button 
                        v-if="recentOperations.length > 0"
                        @click="clearRecentOperations" 
                        class="text-sm px-3 py-1 bg-gray-200 hover:bg-gray-300 rounded transition">
                        Clear All
                    </button>
                </div>
                
                <!-- Empty state -->
                <div v-if="recentOperations.length === 0" class="text-center py-8 text-gray-500">
                    <p class="mb-2">No recent operations</p>
                    <p class="text-sm">Run an operation above to see results here</p>
                </div>
                
                <!-- Operations list -->
                <div v-else class="space-y-3">
                    <div v-for="op in recentOperations" :key="op.id" 
                         class="border rounded-lg p-4 hover:bg-gray-50 transition">
                        <div class="flex items-start justify-between mb-2">
                            <div class="flex-1">
                                <div class="flex items-center gap-2">
                                    <span class="font-semibold capitalize">{{ op.type }}</span>
                                    <span :class="getStatusBadgeClass(op.status)" 
                                          class="px-2 py-1 rounded text-xs font-medium">
                                        {{ op.status }}
                                    </span>
                                </div>
                                <p class="text-sm text-gray-600 mt-1">{{ op.message }}</p>
                            </div>
                            <span class="text-xs text-gray-500 whitespace-nowrap ml-4">
                                {{ formatTime(op.timestamp) }}
                            </span>
                        </div>
                        
                        <!-- Results Grid -->
                        <div v-if="op.results && Object.keys(op.results).length > 0" 
                             class="grid grid-cols-2 md:grid-cols-4 gap-2 mt-3 text-sm">
                            <div v-for="(value, key) in op.results" :key="key" 
                                 :class="getResultClass(key)"
                                 class="p-2 rounded">
                                <div class="font-semibold">{{ value }}</div>
                                <div class="text-xs capitalize">{{ formatKey(key) }}</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `,
    
    data() {
        return {
            recentOperations: [],
            orphans: null,
            orphanBusy: false,
            orphanMessage: ''
        };
    },
    
    computed: {
        stats() {
            return this.$root.stats;
        },
        activeOperation() {
            return this.$root.activeOperation;
        },
        operationStatus() {
            return this.$root.operationStatus;
        },
        operationInProgress() {
            return this.$root.operationInProgress;
        }
    },
    
    methods: {
        onFixApplied() {
            if (this.$root && this.$root.loadStats) {
                this.$root.loadStats();
            }
        },

        startOperation(type) {
            this.$root.startOperation(type);
        },

        clearOperation() {
            this.$root.clearOperation();
        },
        
        // Called by parent app when an operation completes
        onOperationCompleted(operationType, operationStatus) {
            this.addRecentOperation({
                type: operationType,
                status: operationStatus.status === 'error' ? 'error' : 'completed',
                message: operationStatus.message,
                results: operationStatus.results || {},
                timestamp: Date.now()
            });
        },
        
        addRecentOperation(operation) {            
            // Add unique ID
            operation.id = Date.now() + Math.random();
            
            // Add to beginning of array
            this.recentOperations.unshift(operation);
            
            // Keep only last 10 operations
            if (this.recentOperations.length > 10) {
                this.recentOperations = this.recentOperations.slice(0, 10);
            }
                        
            // Save to localStorage
            this.saveRecentOperations();
        },
        
        clearRecentOperations() {
            if (confirm('Clear all recent operation history?')) {
                this.recentOperations = [];
                this.saveRecentOperations();
            }
        },
        
        saveRecentOperations() {
            try {
                const toSave = this.recentOperations.map(op => ({
                    id: op.id,
                    type: op.type,
                    status: op.status,
                    message: op.message,
                    results: op.results,
                    timestamp: op.timestamp
                }));
                localStorage.setItem('fitscat_recent_operations', JSON.stringify(toSave));
            } catch (error) {
                console.error('Error saving recent operations:', error);
            }
        },
        
        loadRecentOperations() {
            try {
                const saved = localStorage.getItem('fitscat_recent_operations');
                if (saved) {
                    this.recentOperations = JSON.parse(saved);
                }
            } catch (error) {
                console.error('Error loading recent operations:', error);
                this.recentOperations = [];
            }
        },
        
        async cleanupDuplicates() {
            const count = this.stats.cleanup && this.stats.cleanup.duplicates;
            if (!count) return;
            
            if (!confirm(`Delete ${count} duplicate file(s) from quarantine/Duplicates? This cannot be undone.`)) {
                return;
            }
            
            try {
                const response = await fetch('/api/operations/cleanup-duplicates', {
                    method: 'DELETE'
                });
                
                if (response.ok) {
                    const result = await response.json();
                    
                    this.addRecentOperation({
                        type: 'cleanup-duplicates',
                        status: 'completed',
                        message: result.message,
                        results: { deleted: result.deleted || count },
                        timestamp: Date.now()
                    });
                    
                    await this.$root.loadStats();
                } else {
                    const error = await response.json();
                    
                    this.addRecentOperation({
                        type: 'cleanup-duplicates',
                        status: 'error',
                        message: `Error: ${error.detail}`,
                        results: {},
                        timestamp: Date.now()
                    });
                }
            } catch (error) {
                console.error('Error cleaning up duplicates:', error);
                
                this.addRecentOperation({
                    type: 'cleanup-duplicates',
                    status: 'error',
                    message: 'Failed to cleanup duplicates',
                    results: {},
                    timestamp: Date.now()
                });
            }
        },
        
        async cleanupBadFiles() {
            const count = this.stats.cleanup && this.stats.cleanup.bad_files;
            if (!count) return;
            
            if (!confirm(`Delete ${count} bad file(s) from quarantine/Bad? This cannot be undone.`)) {
                return;
            }
            
            try {
                const response = await fetch('/api/operations/cleanup-bad-files', {
                    method: 'DELETE'
                });
                
                if (response.ok) {
                    const result = await response.json();
                    
                    this.addRecentOperation({
                        type: 'cleanup-bad-files',
                        status: 'completed',
                        message: result.message,
                        results: { deleted: result.deleted || count },
                        timestamp: Date.now()
                    });
                    
                    await this.$root.loadStats();
                } else {
                    const error = await response.json();
                    
                    this.addRecentOperation({
                        type: 'cleanup-bad-files',
                        status: 'error',
                        message: `Error: ${error.detail}`,
                        results: {},
                        timestamp: Date.now()
                    });
                }
            } catch (error) {
                console.error('Error cleaning up bad files:', error);
                
                this.addRecentOperation({
                    type: 'cleanup-bad-files',
                    status: 'error',
                    message: 'Failed to cleanup bad files',
                    results: {},
                    timestamp: Date.now()
                });
            }
        },
        
        async removeMissingFiles() {
            const count = this.stats.cleanup && this.stats.cleanup.missing_files;
            if (!count) return;
            
            if (!confirm(`Remove ${count} missing file record(s) from database? This cannot be undone.`)) {
                return;
            }
            
            try {
                const response = await fetch('/api/operations/remove-missing?dry_run=false', {
                    method: 'DELETE'
                });
                
                if (response.ok) {
                    const result = await response.json();
                    
                    this.addRecentOperation({
                        type: 'remove-missing',
                        status: 'completed',
                        message: `Removed ${result.stats.removed} missing file records`,
                        results: { removed: result.stats.removed },
                        timestamp: Date.now()
                    });
                    
                    await this.$root.loadStats();
                } else {
                    const error = await response.json();
                    
                    this.addRecentOperation({
                        type: 'remove-missing',
                        status: 'error',
                        message: `Error: ${error.detail}`,
                        results: {},
                        timestamp: Date.now()
                    });
                }
            } catch (error) {
                console.error('Error removing missing files:', error);
                
                this.addRecentOperation({
                    type: 'remove-missing',
                    status: 'error',
                    message: 'Failed to remove missing files',
                    results: {},
                    timestamp: Date.now()
                });
            }
        },
        
        getStatusBadgeClass(status) {
            const classes = {
                'completed': 'bg-green-100 text-green-800',
                'error': 'bg-red-100 text-red-800',
                'running': 'bg-blue-100 text-blue-800'
            };
            return classes[status] || 'bg-gray-100 text-gray-800';
        },
        
        getResultClass(key) {
            const classes = {
                'added': 'bg-green-50 text-green-700',
                'moved': 'bg-blue-50 text-blue-700',
                'deleted': 'bg-orange-50 text-orange-700',
                'removed': 'bg-orange-50 text-orange-700',
                'duplicates': 'bg-yellow-50 text-yellow-700',
                'errors': 'bg-red-50 text-red-700',
                'sessions': 'bg-blue-50 text-blue-700',
                'auto_migrate': 'bg-green-50 text-green-700',
                'needs_review': 'bg-yellow-50 text-yellow-700',
                'manual_only': 'bg-red-50 text-red-700'
            };
            return classes[key] || 'bg-gray-50 text-gray-700';
        },
        
        formatKey(key) {
            return key.replace(/_/g, ' ');
        },
        
        formatTime(timestamp) {
            const date = new Date(timestamp);
            const now = new Date();
            const diffMs = now - date;
            const diffMins = Math.floor(diffMs / 60000);
            
            if (diffMins < 1) return 'Just now';
            if (diffMins < 60) return `${diffMins}m ago`;
            
            const diffHours = Math.floor(diffMins / 60);
            if (diffHours < 24) return `${diffHours}h ago`;
            
            const diffDays = Math.floor(diffHours / 24);
            if (diffDays < 7) return `${diffDays}d ago`;
            
            return date.toLocaleDateString();
        },

        async loadOrphans() {
            try {
                const response = await axios.get('/api/operations/orphans');
                this.orphans = response.data;
            } catch (error) {
                console.error('Error loading orphans:', error);
            }
        },

        async adoptSession(ps) {
            this.orphanBusy = true;
            try {
                await axios.post(`/api/processing-sessions/${encodeURIComponent(ps.id)}/adopt`, { adopted: true });
                await this.loadOrphans();
                if (this.$root.loadStats) await this.$root.loadStats();
            } catch (error) {
                this.$root.errorMessage = error.response?.data?.detail || 'Failed to adopt session';
            } finally {
                this.orphanBusy = false;
            }
        },

        async relinkOrphans() {
            this.orphanBusy = true;
            try {
                const response = await axios.post('/api/operations/relink-orphans');
                this.orphanMessage = `Repaired ${response.data.relinked} processing file link(s)`;
                await this.loadOrphans();
                if (this.$root.loadStats) await this.$root.loadStats();
            } catch (error) {
                this.$root.errorMessage = error.response?.data?.detail || 'Failed to repair links';
            } finally {
                this.orphanBusy = false;
            }
        },

        async startCleanup() {
            const c = this.orphans ? this.orphans.counts : null;
            if (!c) return;
            const lines = [];
            if (c.relinkable_ps_files > 0) lines.push(`- Repair ${c.relinkable_ps_files} processing file link(s)`);
            if (c.unrecoverable_ps_files > 0) lines.push(`- Delete ${c.unrecoverable_ps_files} unrecoverable processing file link(s)`);
            if (c.processing_sessions > 0) lines.push(`- Delete ${c.processing_sessions} processing session(s) with no files (adopted sessions are kept)`);
            if (c.imaging_sessions > 0) lines.push(`- Delete ${c.imaging_sessions} imaging session(s) with no files`);
            if (!confirm('Clean up orphaned records? This will:\n' + lines.join('\n'))) {
                return;
            }

            this.orphanBusy = true;
            try {
                const response = await axios.post('/api/operations/cleanup-orphans');
                const d = response.data.deleted || {};
                this.orphanMessage =
                    `Repaired ${response.data.relinked} link(s); deleted ${d.processing_session_files || 0} link(s), ` +
                    `${d.processing_sessions || 0} processing session(s), ${d.imaging_sessions || 0} imaging session(s)`;
                await this.loadOrphans();
                if (this.$root.loadStats) await this.$root.loadStats();
            } catch (error) {
                console.error('Error during cleanup:', error);
                this.$root.errorMessage = error.response?.data?.detail || 'Failed to clean up orphans';
            } finally {
                this.orphanBusy = false;
            }
        },
    },


    mounted() {
        this.loadRecentOperations();
        this.loadOrphans();
        
        // Register this component with the root app so it can notify us of completed operations
        if (this.$root && this.$root.$refs && this.$root.$refs.operationsTab) {
            this.$root.$refs.operationsTab = this;
        }
        // Alternative: register globally
        window.operationsTabInstance = this;
    },
    
    beforeUnmount() {
        // Clean up global reference
        if (window.operationsTabInstance === this) {
            window.operationsTabInstance = null;
        }
    }
};

window.OperationsTab = OperationsTab;
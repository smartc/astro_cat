/**
 * Calibration Modal Component
 * Handles calibration file discovery and selection workflow
 */

const CalibrationModalComponent = {
    template: `
        <div v-if="showCalibrationModal" class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-250 modal-backdrop">
            <div class="bg-white rounded-lg p-6 max-w-4xl w-full mx-4 max-h-[90vh] overflow-y-auto modal-content">
                <div class="flex justify-between items-center mb-4">
                    <h3 class="text-lg font-bold">Calibration Files for {{ currentCalibrationSession?.name }}</h3>
                    <button @click="closeCalibrationModal" class="text-gray-500 hover:text-gray-700">
                        <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
                        </svg>
                    </button>
                </div>

                <!-- Already Has Calibration Info -->
                <div v-if="hasExistingCalibration()" class="mb-4 p-3 bg-blue-50 border border-blue-200 rounded">
                    <p class="text-sm text-blue-800">
                        <strong>ℹ️ This session already has:</strong>
                        <span v-if="calibrationMatches.already_has.darks"> Dark frames</span><span v-if="calibrationMatches.already_has.darks && (calibrationMatches.already_has.flats || calibrationMatches.already_has.bias)">,</span>
                        <span v-if="calibrationMatches.already_has.flats"> Flat frames</span><span v-if="calibrationMatches.already_has.flats && calibrationMatches.already_has.bias">,</span>
                        <span v-if="calibrationMatches.already_has.bias"> Bias frames</span>
                    </p>
                    <p class="text-xs text-blue-600 mt-1">Showing only new matches not already in session</p>
                </div>
                
                <!-- Loading State -->
                <div v-if="calibrationLoading" class="text-center py-8">
                    <div class="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
                    <p class="mt-2 text-gray-600">Finding calibration matches...</p>
                </div>
                
                <!-- No Matches Found -->
                <div v-else-if="!hasAnyCalibrationMatches()" class="text-center py-8">
                    <div class="text-4xl mb-4">🔍</div>
                    <p class="text-gray-600 text-lg">No matching calibration files found for this session.</p>
                    <p class="text-sm text-gray-500 mt-2">Calibration files are matched based on camera, telescope, and capture date proximity.</p>
                    <div class="mt-4">
                        <button @click="closeCalibrationModal" class="btn btn-blue">
                            Close
                        </button>
                    </div>
                </div>
                
                <!-- Calibration Results -->
                <div v-else class="space-y-6">
                    <div class="bg-blue-50 p-4 rounded-lg">
                        <h4 class="font-semibold text-blue-800 mb-2">📋 Review Calibration Matches</h4>
                        <p class="text-sm text-blue-700">
                            Select which calibration types to add to your processing session. Files are automatically matched based on camera, telescope, and capture date.
                        </p>
                    </div>
                    
                    <!-- Calibration Type Sections -->
                    <div v-for="(matches, frameType) in getCalibrationFrameTypes()" :key="frameType" class="border rounded-lg p-4 calibration-match-card">
                        <div class="flex items-center justify-between mb-3">
                            <div class="flex items-center space-x-3">
                                <input 
                                    type="checkbox" 
                                    :id="'select-' + frameType"
                                    v-model="selectedCalibrationTypes[frameType]"
                                    class="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500 calibration-checkbox"
                                >
                                <label :for="'select-' + frameType" class="text-lg font-semibold capitalize cursor-pointer">
                                    {{ frameType }} Frames
                                </label>
                                <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800 frame-type-badge">
                                    {{ getTotalFilesForFrameType(matches) }} files
                                </span>
                            </div>
                        </div>
                        
                        <!-- Match Details -->
                        <div class="space-y-3">
                            <div v-for="(match, index) in matches" :key="index" class="bg-gray-50 p-3 rounded border-l-4 border-blue-400">
                                <div class="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                                    <div>
                                        <strong>Session:</strong> {{ match.capture_session_id }}<br>
                                        <strong>Camera:</strong> {{ match.camera }}<br>
                                        <span v-if="match.telescope">
                                            <strong>Telescope:</strong> {{ match.telescope }}<br>
                                        </span>
                                        <span v-if="match.filters && match.filters.length > 0">
                                            <strong>Filter:</strong> {{ match.filters.join(', ') }}<br>
                                        </span>
                                        <span v-if="match.exposure_times && match.exposure_times.length > 0">
                                            <strong>Exposure:</strong> {{ match.exposure_times.join(', ') }}s<br>
                                        </span>
                                    </div>
                                    <div>
                                        <strong>Calibration Date:</strong> {{ formatDate(match.capture_date) }}<br>
                                        <span v-if="match.matched_light_dates">
                                            <strong>Matches Lights:</strong> {{ formatDateRange(match.matched_light_dates) }}<br>
                                        </span>
                                        <strong>Files:</strong> {{ match.file_count }}<br>
                                        <span v-if="match.days_from_lights !== null && match.days_from_lights !== undefined">
                                            <span class="inline-flex items-center px-2 py-1 rounded text-xs font-medium"
                                                  :class="getTemporalProximityBadge(match.days_from_lights, frameType).class">
                                                {{ getTemporalProximityBadge(match.days_from_lights, frameType).text }}
                                            </span>
                                        </span>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- Multi-date warning -->
                    <div v-if="hasMultipleDateClusters()" class="mt-4 p-3 bg-yellow-50 border-l-4 border-yellow-400 text-yellow-800 text-sm">
                        <strong>Note:</strong> Your session contains light frames from multiple time periods. 
                        Calibration has been matched to each period separately for best results.
                    </div>
                    
                    <!-- Action Buttons -->
                    <div class="flex justify-between items-center pt-4 border-t">
                        <div class="text-sm text-gray-600">
                            <span v-if="getSelectedCalibrationCount() > 0" class="text-green-600 font-medium">
                                ✓ {{ getSelectedCalibrationCount() }} calibration files selected
                            </span>
                            <span v-else class="text-gray-500">
                                No calibration files selected
                            </span>
                        </div>
                        <div class="flex space-x-3">
                            <button @click="closeCalibrationModal" class="btn btn-gray">
                                Cancel
                            </button>
                            <button 
                                @click="addSelectedCalibrationFiles" 
                                :disabled="getSelectedCalibrationCount() === 0"
                                class="btn btn-green"
                            >
                                Add Selected Files
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `,
    
    data() {
        return {
            showCalibrationModal: false,
            calibrationLoading: false,
            calibrationMatches: {},
            selectedCalibrationTypes: {},
            currentCalibrationSession: null,
        };
    },
    
    methods: {
        async findCalibrationFiles(sessionId) {
            try {
                this.calibrationLoading = true;
                this.calibrationMatches = {};
                this.selectedCalibrationTypes = {};
                this.showCalibrationModal = true;
                
                const response = await ApiService.processingSessions.getCalibrationMatches(sessionId);
                this.calibrationMatches = response.data;
                
                // Access parent's processingSessions
                const app = this.$root;
                this.currentCalibrationSession = app.processingSessions.find(s => s.id === sessionId);
                
            } catch (error) {
                console.error('Error finding calibration files:', error);
                this.showCalibrationModal = false;
                alert(`Failed to find calibration files: ${error.response?.data?.detail || error.message}`);
            } finally {
                this.calibrationLoading = false;
            }
        },
        
        async addSelectedCalibrationFiles() {
            try {
                const selectedIds = [];
                
                // Extract file IDs from selected calibration types
                Object.keys(this.selectedCalibrationTypes).forEach(frameType => {
                    if (this.selectedCalibrationTypes[frameType]) {
                        const matches = this.calibrationMatches[frameType];
                        if (Array.isArray(matches)) {
                            matches.forEach(match => {
                                if (match.file_ids && Array.isArray(match.file_ids)) {
                                    selectedIds.push(...match.file_ids);
                                }
                            });
                        }
                    }
                });
                
                // One calibration set can match several groups of nights; send each file once
                const fileIds = [...new Set(selectedIds)];
                
                if (fileIds.length === 0) {
                    return;
                }
                
                console.log('Sending file IDs:', fileIds);
                
                const app = this.$root;
                await ApiService.processingSessions.addFiles(
                    this.currentCalibrationSession.id,
                    fileIds
                );
                
                this.closeCalibrationModal();
                alert(`Added ${fileIds.length} calibration files to session!`);
                
                await app.loadProcessingSessions();

                // REFRESH STATS AFTER ADDING CALIBRATION
                await window.refreshStats();
                
            } catch (error) {
                console.error('Error adding calibration files:', error);
                this.closeCalibrationModal();
                alert(`Error: ${error.response?.data?.detail || error.message}`);
            }
        },
        
        closeCalibrationModal() {
            this.showCalibrationModal = false;
            this.calibrationLoading = false;
            this.calibrationMatches = {};
            this.selectedCalibrationTypes = {};
            this.currentCalibrationSession = null;
        },
        
        getCalibrationFrameTypes() {
            const result = {};
            ['darks', 'flats', 'bias'].forEach(frameType => {
                if (this.calibrationMatches[frameType] && Array.isArray(this.calibrationMatches[frameType])) {
                    result[frameType] = this.calibrationMatches[frameType];
                }
            });
            return result;
        },
        
        hasAnyCalibrationMatches() {
            const frameTypes = this.getCalibrationFrameTypes();
            return Object.keys(frameTypes).length > 0;
        },
        
        getTotalFilesForFrameType(matches) {
            if (!Array.isArray(matches)) {
                return 0;
            }
            
            return matches.reduce((sum, match) => sum + match.file_count, 0);
        },
        
        getSelectedCalibrationCount() {
            let total = 0;
            Object.keys(this.selectedCalibrationTypes).forEach(frameType => {
                if (this.selectedCalibrationTypes[frameType]) {
                    const matches = this.calibrationMatches[frameType];
                    if (Array.isArray(matches)) {
                        total += this.getTotalFilesForFrameType(matches);
                    }
                }
            });
            return total;
        },

        hasExistingCalibration() {
            if (!this.calibrationMatches || !this.calibrationMatches.already_has) {
                return false;
            }
            const has = this.calibrationMatches.already_has;
            return has.darks || has.flats || has.bias;
        },
        
        formatDate(dateString) {
            if (!dateString) return 'N/A';
            // A bare YYYY-MM-DD parses as UTC, which shows as the day before in the Americas
            const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(dateString);
            return new Date(isDateOnly ? `${dateString}T00:00:00` : dateString).toLocaleDateString();
        },

        formatDateRange(dates) {
            if (!dates || dates.length === 0) return 'N/A';
            if (dates.length === 1) return this.formatDate(dates[0]);
            return `${this.formatDate(dates[0])} to ${this.formatDate(dates[dates.length - 1])}`;
        },
        
        getTemporalProximityBadge(daysFromLights, frameType) {
            if (daysFromLights === null || daysFromLights === undefined) {
                return { text: '', class: '' };
            }
            
            // For flats, use tiered color coding
            if (frameType === 'flats') {
                if (daysFromLights === 0) {
                    return { text: 'Same day', class: 'bg-green-100 text-green-800' };
                } else if (daysFromLights <= 7) {
                    return { text: `${daysFromLights}d close`, class: 'bg-green-100 text-green-800' };
                } else if (daysFromLights <= 30) {
                    return { text: `${daysFromLights}d away`, class: 'bg-green-100 text-green-800' };
                } else if (daysFromLights <= 60) {
                    return { text: `${daysFromLights}d away`, class: 'bg-yellow-100 text-yellow-800' };
                } else if (daysFromLights <= 90) {
                    return { text: `${daysFromLights}d away`, class: 'bg-red-100 text-red-800' };
                } else {
                    return { text: `${daysFromLights}d (too old)`, class: 'bg-gray-100 text-gray-800' };
                }
            } else {
                // For darks and bias, simpler color coding
                if (daysFromLights === 0) {
                    return { text: 'Same day', class: 'bg-green-100 text-green-800' };
                } else if (daysFromLights <= 7) {
                    return { text: `${daysFromLights}d close`, class: 'bg-green-100 text-green-800' };
                } else if (daysFromLights <= 30) {
                    return { text: `${daysFromLights}d away`, class: 'bg-yellow-100 text-yellow-800' };
                } else {
                    return { text: `${daysFromLights}d away`, class: 'bg-orange-100 text-orange-800' };
                }
            }
        },
        
        hasMultipleDateClusters() {
            // Check if there are multiple distinct date clusters across all calibration matches
            const dateGroups = new Set();
            ['darks', 'flats', 'bias'].forEach(frameType => {
                const matches = this.calibrationMatches[frameType];
                if (Array.isArray(matches)) {
                    matches.forEach(match => {
                        if (match.matched_light_dates) {
                            dateGroups.add(JSON.stringify(match.matched_light_dates));
                        }
                    });
                }
            });
            return dateGroups.size > 1;
        }
    }
};

window.CalibrationModalComponent = CalibrationModalComponent;
/**
 * API Service - Centralized API calls for FITS Cataloger
 */

const ApiService = {
    stats: {
        getStats: () => axios.get('/api/stats')
    },

    overview: {
        getTargets: () => axios.get('/api/targets'),
        getHistory: () => axios.get('/api/imaging-history')
    },

    files: {
        getFiles: (params) => axios.get('/api/files', { params }),
        getFilterOptions: () => axios.get('/api/filter-options'),
        getAllFileIds: (params) => axios.get('/api/files/ids', { params }) 
    },
    
    imagingSessions: {
        getAll: (params) => axios.get('/api/imaging-sessions', { params }),
        getDetails: (sessionId) => axios.get(`/api/imaging-sessions/${sessionId}/details`),
        getSky: (sessionId) => axios.get(`/api/imaging-sessions/${encodeURIComponent(sessionId)}/sky`),
        getIds: (params) => axios.get('/api/imaging-sessions/ids', { params }),
        getLights: (sessionIds) => axios.post('/api/imaging-sessions/lights', { session_ids: sessionIds }),
        getProcessingSessions: (sessionId) => axios.get(`/api/imaging-sessions/${sessionId}/processing-sessions`), // NEW
    },

    solving: {
        get: () => axios.get('/api/solving'),
        save: (settings) => axios.put('/api/solving', settings),
        retry: () => axios.post('/api/solving/retry'),
    },

    filters: {
        getAll: () => axios.get('/api/filters'),
        add: (values) => axios.post('/api/filters', values),
        save: (id, values) => axios.put(`/api/filters/${id}`, values),
        addName: (id, name) => axios.post(`/api/filters/${id}/names`, { name }),
        remove: (id) => axios.delete(`/api/filters/${id}`),
    },

    planner: {
        get: () => axios.get('/api/planner'),
        saveLimits: (limits) => axios.put('/api/planner/limits', limits),
        saveSite: (site, id) => id ? axios.put(`/api/planner/sites/${id}`, site) : axios.post('/api/planner/sites', site),
        removeSite: (id) => axios.delete(`/api/planner/sites/${id}`),
        saveHorizon: (siteId, horizon, id) => id ? axios.put(`/api/planner/sites/${siteId}/horizons/${id}`, horizon) : axios.post(`/api/planner/sites/${siteId}/horizons`, horizon),
        removeHorizon: (siteId, id) => axios.delete(`/api/planner/sites/${siteId}/horizons/${id}`),
        getTonight: (site) => axios.get('/api/planner/tonight', { params: { site } }),
        getForecast: (siteId) => axios.get(`/api/planner/forecast/${siteId}`),
        getScoring: () => axios.get('/api/planner/forecast/scoring'),
        saveScoring: (scoring) => axios.put('/api/planner/forecast/scoring', scoring),
        findObjects: (q) => axios.get('/api/planner/objects', { params: { q } }),
        getSuggestions: (wish) => axios.get('/api/planner/suggestions', { params: wish }),
        getWishes: () => axios.get('/api/planner/wishes'),
        saveWish: (wish, id) => id ? axios.put(`/api/planner/wishes/${id}`, wish) : axios.post('/api/planner/wishes', wish),
        saveWishList: (list, id) => id ? axios.put(`/api/planner/wishes/lists/${id}`, list) : axios.post('/api/planner/wishes/lists', list),
        removeWishList: (id) => axios.delete(`/api/planner/wishes/lists/${id}`),
        removeWish: (id) => axios.delete(`/api/planner/wishes/${id}`),
        getSeason: (question) => axios.get('/api/planner/season', { params: question }),
        getNight: (when, question) => axios.get(`/api/planner/night/${when}`, { params: question }),
    },

    // Of Target Scheduler
    projects: {
        get: () => axios.get('/api/projects'),
        refresh: () => axios.post('/api/projects/refresh'),
        getStatus: () => axios.get('/api/projects/status'),
        changeSettings: (values) => axios.put('/api/projects/settings', values),
        chooseGear: (computer, profile, values) => axios.put(`/api/projects/computers/${computer}/gear/${encodeURIComponent(profile)}`, values),
        usePlan: (computer, values) => axios.put(`/api/projects/computers/${computer}/plan`, values),
        getComputers: () => axios.get('/api/projects/computers'),
        saveComputer: (values, id) => id ? axios.put(`/api/projects/computers/${id}`, values) : axios.post('/api/projects/computers', values),
        importHorizon: (id, values) => axios.post(`/api/projects/computers/${id}/horizon`, values),
        removeComputer: (id) => axios.delete(`/api/projects/computers/${id}`),
    },

    finalImages: {
        getAll: (setId) => axios.get(`/api/final-images/${encodeURIComponent(setId)}`),
        acquisition: (setId, name) => axios.get(`/api/final-images/${encodeURIComponent(setId)}/${encodeURIComponent(name)}/acquisition.csv`, { responseType: 'text' }),
        save: (setId, name, values) => axios.put(`/api/final-images/${encodeURIComponent(setId)}/${encodeURIComponent(name)}`, values),
    },

    quality: {
        ofImagingSession: (sessionId) => axios.get(`/api/quality/imaging-session/${encodeURIComponent(sessionId)}`),
        ofProcessingSet: (setId) => axios.get(`/api/quality/processing-set/${encodeURIComponent(setId)}`),
        // Limits that are null don't count
        check: (setId, target, limits) => axios.post(`/api/quality/processing-set/${encodeURIComponent(setId)}/check`, limits, { params: { target } }),
        getLimits: () => axios.get('/api/quality/limits'),
        saveLimits: (limits) => axios.put('/api/quality/limits', limits),
        previewLimits: (limits) => axios.post('/api/quality/limits/preview', limits),
    },

    processingSessions: {
        getAll: (params) => axios.get('/api/processing-sessions', { params }),
        getById: (sessionId) => axios.get(`/api/processing-sessions/${sessionId}`),
        getIds: (params) => axios.get('/api/processing-sessions/ids', { params }),
        getFiles: (sessionId) => axios.get(`/api/processing-sessions/${sessionId}/files`),
        getMatchingFrames: (sessionId) => axios.get(`/api/processing-sessions/${encodeURIComponent(sessionId)}/matching-frames`),
        solve: (sessionId) => axios.post(`/api/processing-sessions/${encodeURIComponent(sessionId)}/solve`),
        getSolve: (sessionId) => axios.get(`/api/processing-sessions/${encodeURIComponent(sessionId)}/solve`),
        getSky: (sessionId) => axios.get(`/api/processing-sessions/${encodeURIComponent(sessionId)}/sky`),
        getSaveSolution: (sessionId) => axios.get(`/api/processing-sessions/${encodeURIComponent(sessionId)}/save-solution`),
        saveSolution: (sessionId, file) => axios.post(`/api/processing-sessions/${encodeURIComponent(sessionId)}/save-solution`, { file }),
        getFinalImages: (sessionId) => axios.get(`/api/processing-sessions/${encodeURIComponent(sessionId)}/final-images`),
        setAstrobinUrl: (sessionId, url) => axios.put(`/api/processing-sessions/${encodeURIComponent(sessionId)}/astrobin`, { url }),
        setThumbnail: (sessionId, file) => axios.put(`/api/processing-sessions/${encodeURIComponent(sessionId)}/thumbnail`, { file }),
        create: (payload) => axios.post('/api/processing-sessions', payload),
        addFiles: (sessionId, fileIds) => 
            axios.post(`/api/processing-sessions/${sessionId}/add-files`, fileIds, {
                headers: { 'Content-Type': 'application/json' }
            }),
        updateStatus: (sessionId, payload) => 
            axios.put(`/api/processing-sessions/${sessionId}/status`, payload),
        getDeletePreview: (sessionId) => axios.get(`/api/processing-sessions/${encodeURIComponent(sessionId)}/delete-preview`),
        delete: (sessionId, { removeFiles = false, removeNotes = false } = {}) =>
            axios.delete(`/api/processing-sessions/${encodeURIComponent(sessionId)}`, { params: { remove_files: removeFiles, remove_notes: removeNotes } }),
        getCalibrationMatches: (sessionId) => 
            axios.get(`/api/processing-sessions/${sessionId}/calibration-matches`),
        setFlatChoices: (sessionId, choices) =>
            axios.put(`/api/processing-sessions/${encodeURIComponent(sessionId)}/flat-choices`, choices),
        groupFlats: (sessionId, dryRun = false) =>
            axios.post(`/api/processing-sessions/${sessionId}/group-flats?dry_run=${dryRun}`),
        removeLights: (sessionId, groups, dryRun = false) =>
            axios.post(`/api/processing-sessions/${encodeURIComponent(sessionId)}/remove-lights`, groups, { params: { dry_run: dryRun } }),
        removeLightFiles: (sessionId, fileIds, dryRun = false) =>
            axios.post(`/api/processing-sessions/${encodeURIComponent(sessionId)}/remove-light-files`, fileIds, { params: { dry_run: dryRun } }),
        removeObject: (sessionId, objectName) =>
            axios.delete(`/api/processing-sessions/${sessionId}/objects/${encodeURIComponent(objectName)}`),
    },

    sessionSearch: {
        search: (criteria) => axios.post('/api/session-search', criteria),
        facets: (criteria) => axios.post('/api/session-search/facets', criteria),
        fileIds: (payload) => axios.post('/api/session-search/file-ids', payload),
    },

    operations: {
        startScan: () => axios.post('/api/operations/scan'),
        startValidate: () => axios.post('/api/operations/validate'),
        startMigrate: () => axios.post('/api/operations/migrate'),
        getStatus: (taskId) => axios.get(`/api/operations/status/${taskId}`)
    }
};

window.ApiService = ApiService;
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Globe, Monitor, Moon, RotateCcw, Save, Settings, Sun, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext.tsx';
import { useTheme } from '../context/ThemeContext.tsx';
import { apiClient } from '../services/api.ts';
import type {
  CodeSwitchingMode,
  ExplanationDepth,
  ExplanationLevel,
  LanguageOption,
  ScriptMode,
  TeachingStyle,
  TechTermMode,
  UnderstandXPreferences,
} from '../types/understandx.ts';
import { Button, ConfirmDialog, PageHeader, Panel } from '../components/ui.tsx';
import { SearchableLanguagePicker } from '../components/understandx/SearchableLanguagePicker.tsx';
import { LanguagePreviewCard } from '../components/understandx/LanguagePreviewCard.tsx';
import { downloadTextFile } from '../utils/format.ts';

export function SettingsPage() {
  const { account, profile, refreshProfile } = useAuth();
  const { themeMode, setTheme } = useTheme();
  const queryClient = useQueryClient();

  const [displayName, setDisplayName] = useState('');
  const [institution, setInstitution] = useState('');
  const [researchField, setResearchField] = useState('');
  const [bio, setBio] = useState('');
  const [preferredLevel, setPreferredLevel] = useState<'beginner' | 'intermediate' | 'advanced'>('intermediate');
  const [profileDirty, setProfileDirty] = useState(false);
  const [profileSaveState, setProfileSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  // Universal Language Preferences state
  const { data: languagesData } = useQuery({
    queryKey: ['understandx-languages'],
    queryFn: async () =>
      (await apiClient.get<{ languages: LanguageOption[] }>('/understandx/languages')).data
        .languages,
  });
  const { data: langPrefsData } = useQuery({
    queryKey: ['understandx-preferences'],
    queryFn: async () =>
      (await apiClient.get<{ preferences: UnderstandXPreferences }>('/understandx/preferences'))
        .data.preferences,
  });

  const languages = languagesData ?? [];
  const [uxLang, setUxLang] = useState('en');
  const [uxScript, setUxScript] = useState<ScriptMode>('native');
  const [uxCsMode, setUxCsMode] = useState<CodeSwitchingMode>('auto');
  const [uxTechMode, setUxTechMode] = useState<TechTermMode>('keep_english');
  const [uxLevel, setUxLevel] = useState<ExplanationLevel>('intermediate');
  const [uxDepth, setUxDepth] = useState<ExplanationDepth>('standard');
  const [uxStyle, setUxStyle] = useState<TeachingStyle>('teacher');
  const [savingLang, setSavingLang] = useState(false);
  const [langDirty, setLangDirty] = useState(false);
  const [langSaveState, setLangSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  useEffect(() => {
    if (profileDirty) return;
    setDisplayName(profile?.displayName ?? account?.name ?? '');
    setInstitution(profile?.institution ?? '');
    setResearchField(profile?.researchField ?? '');
    setBio(profile?.bio ?? '');
    setPreferredLevel(profile?.preferredLevel ?? 'intermediate');
  }, [profile, account, profileDirty]);

  useEffect(() => {
    if (langPrefsData && !langDirty) {
      setUxLang(langPrefsData.preferredLanguage || 'en');
      setUxScript(langPrefsData.scriptMode || 'native');
      setUxCsMode(langPrefsData.codeSwitchingMode || (langPrefsData.codeSwitching ? 'auto' : 'off'));
      setUxTechMode(langPrefsData.techTermMode || 'keep_english');
      setUxLevel(langPrefsData.defaultLevel || 'intermediate');
      setUxDepth(langPrefsData.explanationDepth || 'standard');
      setUxStyle(langPrefsData.teachingStyle || 'teacher');
    }
  }, [langPrefsData, langDirty]);

  const activeLangMeta = useMemo(
    () => languages.find((l) => l.code === uxLang),
    [languages, uxLang]
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      toast.error('Display name is required.');
      return;
    }
    setSaving(true);
    setProfileSaveState('saving');
    try {
      await apiClient.put('/profile', {
        displayName: displayName.trim(),
        institution: institution.trim(),
        researchField: researchField.trim(),
        bio: bio.trim(),
        preferredLevel,
        themePreference: themeMode,
      });
      setProfileDirty(false);
      await refreshProfile();
      setProfileSaveState('saved');
      toast.success('Profile preferences saved.');
    } catch (err) {
      setProfileSaveState('error');
      toast.error(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveLanguagePrefs = async () => {
    setSavingLang(true);
    setLangSaveState('saving');
    try {
      await apiClient.put('/understandx/preferences', {
        preferredLanguage: uxLang,
        scriptMode: uxScript,
        codeSwitching: uxCsMode !== 'off',
        codeSwitchingMode: uxCsMode,
        techTermMode: uxTechMode,
        defaultLevel: uxLevel,
        explanationDepth: uxDepth,
        teachingStyle: uxStyle,
      });
      setLangDirty(false);
      await queryClient.invalidateQueries({ queryKey: ['understandx-preferences'] });
      setLangSaveState('saved');
      toast.success('Universal language defaults updated across NAROKA MIND.');
    } catch (err) {
      setLangSaveState('error');
      toast.error(err instanceof Error ? err.message : 'Failed to save language preferences.');
    } finally {
      setSavingLang(false);
    }
  };

  const handleResetLanguagePrefs = async () => {
    setSavingLang(true);
    setLangSaveState('saving');
    try {
      await apiClient.post('/understandx/preferences/reset');
      setLangDirty(false);
      await queryClient.invalidateQueries({ queryKey: ['understandx-preferences'] });
      setLangSaveState('saved');
      toast.success('Language preferences reset to defaults.');
    } catch (err) {
      setLangSaveState('error');
      toast.error(err instanceof Error ? err.message : 'Failed to reset language preferences.');
    } finally {
      setSavingLang(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const { data } = await apiClient.get('/export');
      downloadTextFile(
        `naroka-mind-export-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(data, null, 2),
        'application/json'
      );
      toast.success('Library exported.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  const handleClearData = async () => {
    setClearing(true);
    try {
      await apiClient.delete('/account-data');
      queryClient.clear();
      await refreshProfile();
      toast.success('All workspace documents and analysis records were cleared.');
      setConfirmClear(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to clear account data.');
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-8 max-w-3xl">
      <PageHeader
        title="Profile & Settings"
        description="Manage your researcher profile, universal multilingual teaching defaults, interface theme, data export, and retention controls."
        icon={<Settings className="w-5 h-5" />}
        accentColor="#CBD5E1"
      />

      <Panel className="p-6">
        <form onSubmit={handleSave} className="space-y-5">
          <div className="flex items-center justify-between border-b border-border pb-4">
            <div>
              <h2 className="font-display text-base font-semibold text-fg">
                Researcher Profile
              </h2>
              <p className="text-xs text-fg-muted mt-0.5">{account?.email}</p>
            </div>
            <div className="inline-flex items-center gap-1 p-1 bg-surface-muted border border-border rounded-lg">
              {(
                [
                  { mode: 'light', label: 'Light', icon: Sun },
                  { mode: 'dark', label: 'Dark', icon: Moon },
                  { mode: 'system', label: 'System', icon: Monitor },
                ] as const
              ).map(({ mode, label, icon: Icon }) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setTheme(mode);
                    setProfileDirty(true);
                    setProfileSaveState('idle');
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md inline-flex items-center gap-1 cursor-pointer transition-colors ${
                    themeMode === mode
                      ? 'bg-surface text-fg border border-border shadow-xs'
                      : 'text-fg-secondary hover:text-fg border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">
                Display Name
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  setProfileDirty(true);
                  setProfileSaveState('idle');
                }}
                className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">
                Institution / Lab
              </label>
              <input
                type="text"
                value={institution}
                onChange={(e) => {
                  setInstitution(e.target.value);
                  setProfileDirty(true);
                  setProfileSaveState('idle');
                }}
                placeholder="University or organization"
                className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">
                Primary Research Field
              </label>
              <input
                type="text"
                value={researchField}
                onChange={(e) => {
                  setResearchField(e.target.value);
                  setProfileDirty(true);
                  setProfileSaveState('idle');
                }}
                placeholder="e.g. Machine Learning, Bioinformatics"
                className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-fg-secondary mb-1">
                Default Explanation Level
              </label>
              <select
                value={preferredLevel}
                onChange={(e) => {
                  setPreferredLevel(e.target.value as 'beginner' | 'intermediate' | 'advanced');
                  setProfileDirty(true);
                  setProfileSaveState('idle');
                }}
                className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted"
              >
                <option value="beginner">Beginner</option>
                <option value="intermediate">Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-fg-secondary mb-1">
              Research Focus / Bio
            </label>
            <textarea
              rows={3}
              value={bio}
              onChange={(e) => {
                setBio(e.target.value);
                setProfileDirty(true);
                setProfileSaveState('idle');
              }}
              placeholder="Briefly describe your current thesis, reading goals, or domain focus."
              className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted"
            />
          </div>

          <div className="flex items-center justify-end gap-3">
            {profileSaveState === 'saved' && !profileDirty && (
              <span className="text-xs text-success">Saved</span>
            )}
            {profileSaveState === 'error' && (
              <span className="text-xs text-error">Save failed — please retry</span>
            )}
            {profileDirty && profileSaveState !== 'saving' && profileSaveState !== 'error' && (
              <span className="text-xs text-fg-muted">Unsaved changes</span>
            )}
            <Button type="submit" loading={saving}>
              <Save className="w-4 h-4" />
              Save Changes
            </Button>
          </div>
        </form>
      </Panel>

      {/* Universal Language Preferences */}
      <Panel className="p-6 space-y-5">
        <div className="flex items-start justify-between gap-3 border-b border-border pb-4">
          <div className="space-y-0.5">
            <h2 className="font-display text-base font-semibold text-fg flex items-center gap-2">
              <Globe className="w-4 h-4 text-primary" />
              Universal Language Preferences
            </h2>
            <p className="text-xs text-fg-muted">
              Defaults apply automatically to UnderstandX AI and Research Chat. Temporary switches inside a session never overwrite these settings.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <SearchableLanguagePicker
            label="Preferred Explanation Language"
            languages={languages}
            value={uxLang}
            onChange={(next) => {
              setUxLang(next);
              setLangDirty(true);
              setLangSaveState('idle');
              const meta = languages.find((l) => l.code === next);
              if (meta && !meta.supportsRomanization && uxScript === 'transliteration') {
                setUxScript('native');
              }
            }}
          />

          <div className="text-xs space-y-1">
            <span className="block font-medium text-fg-secondary">
              Default Script Mode
            </span>
            <select
              value={uxScript}
              onChange={(e) => {
                setUxScript(e.target.value as ScriptMode);
                setLangDirty(true);
                setLangSaveState('idle');
              }}
              className="w-full px-3 py-2 text-xs rounded-lg border border-border-strong bg-surface-muted"
            >
              <option value="native">Native Script</option>
              <option
                value="transliteration"
                disabled={
                  Boolean(
                    activeLangMeta &&
                      activeLangMeta.code !== 'auto' &&
                      activeLangMeta.code !== 'en' &&
                      !activeLangMeta.supportsRomanization
                  )
                }
              >
                Romanized Script ({activeLangMeta?.romanizationLabel ?? 'Latin letters'})
              </option>
              <option value="mixed">Mixed Code-Switched</option>
            </select>
          </div>

          <div className="text-xs space-y-1">
            <span className="block font-medium text-fg-secondary">
              Code-Switching Mode
            </span>
            <select
              value={uxCsMode}
              onChange={(e) => {
                setUxCsMode(e.target.value as CodeSwitchingMode);
                setLangDirty(true);
                setLangSaveState('idle');
              }}
              className="w-full px-3 py-2 text-xs rounded-lg border border-border-strong bg-surface-muted"
            >
              <option value="auto">Auto (recommended)</option>
              <option value="on">Always ON</option>
              <option value="off">OFF (clean single language)</option>
            </select>
          </div>

          <div className="text-xs space-y-1">
            <span className="block font-medium text-fg-secondary">
              Technical Terminology
            </span>
            <select
              value={uxTechMode}
              onChange={(e) => {
                setUxTechMode(e.target.value as TechTermMode);
                setLangDirty(true);
                setLangSaveState('idle');
              }}
              className="w-full px-3 py-2 text-xs rounded-lg border border-border-strong bg-surface-muted"
            >
              <option value="keep_english">Keep English technical terms</option>
              <option value="bilingual">Bilingual (English + meaning)</option>
              <option value="translated">Translate where established</option>
            </select>
          </div>

          <div className="text-xs space-y-1">
            <span className="block font-medium text-fg-secondary">
              Explanation Depth
            </span>
            <select
              value={uxDepth}
              onChange={(e) => {
                setUxDepth(e.target.value as ExplanationDepth);
                setLangDirty(true);
                setLangSaveState('idle');
              }}
              className="w-full px-3 py-2 text-xs rounded-lg border border-border-strong bg-surface-muted"
            >
              <option value="concise">Concise</option>
              <option value="standard">Standard</option>
              <option value="deep">Deep Dive</option>
            </select>
          </div>

          <div className="text-xs space-y-1">
            <span className="block font-medium text-fg-secondary">
              Teaching Style
            </span>
            <select
              value={uxStyle}
              onChange={(e) => {
                setUxStyle(e.target.value as TeachingStyle);
                setLangDirty(true);
                setLangSaveState('idle');
              }}
              className="w-full px-3 py-2 text-xs rounded-lg border border-border-strong bg-surface-muted"
            >
              <option value="teacher">Patient Teacher</option>
              <option value="socratic">Socratic Mentor</option>
              <option value="practical">Practical Engineer</option>
              <option value="academic">Academic Scholar</option>
            </select>
          </div>
        </div>

        <LanguagePreviewCard
          languageMeta={activeLangMeta}
          scriptMode={uxScript}
          codeSwitchingMode={uxCsMode}
          techTermMode={uxTechMode}
          explanationDepth={uxDepth}
          teachingStyle={uxStyle}
        />

        <div className="flex items-center justify-end gap-3">
          {langSaveState === 'saved' && !langDirty && (
            <span className="text-xs text-success">Saved</span>
          )}
          {langSaveState === 'error' && (
            <span className="text-xs text-error">Save failed — please retry</span>
          )}
          {langDirty && langSaveState !== 'saving' && langSaveState !== 'error' && (
            <span className="text-xs text-fg-muted">Unsaved changes</span>
          )}
          <Button variant="ghost" size="sm" loading={savingLang} onClick={handleResetLanguagePrefs}>
            <RotateCcw className="w-3.5 h-3.5" />
            Reset to Defaults
          </Button>
          <Button size="sm" loading={savingLang} onClick={handleSaveLanguagePrefs}>
            <Save className="w-3.5 h-3.5" />
            Save Language Defaults
          </Button>
        </div>
      </Panel>

      <Panel className="p-6 space-y-5">
        <div>
          <h2 className="font-display text-base font-semibold text-fg">
            Brand Identity & Logo Kit
          </h2>
          <p className="text-xs text-fg-muted mt-0.5">
            Download vector SVG assets for NAROKA MIND—optimized for dark backgrounds, light backgrounds, app icons, and browser favicons.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-border bg-[#171717] p-6 flex flex-col items-center justify-center gap-4 min-h-[140px]">
            <img
              src="/naroka-mind-logo-full-dark.svg"
              alt="NAROKA MIND dark background horizontal logo"
              className="h-14 w-auto max-w-full"
            />
            <div className="flex flex-wrap items-center justify-center gap-2">
              <a
                href="/naroka-mind-logo-dark.svg"
                download="naroka-mind-logo-dark.svg"
                className="text-xs font-medium text-[#FFAA33] hover:text-white underline underline-offset-2"
              >
                Wordmark SVG
              </a>
              <span className="text-[#63402D]">·</span>
              <a
                href="/naroka-mind-logo-full-dark.svg"
                download="naroka-mind-logo-full-dark.svg"
                className="text-xs font-medium text-[#FF7518] hover:text-white underline underline-offset-2"
              >
                With Tagline SVG
              </a>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-[#FAF6F3] p-6 flex flex-col items-center justify-center gap-4 min-h-[140px]">
            <img
              src="/naroka-mind-logo-full-light.svg"
              alt="NAROKA MIND light background horizontal logo"
              className="h-14 w-auto max-w-full"
            />
            <div className="flex flex-wrap items-center justify-center gap-2">
              <a
                href="/naroka-mind-logo-light.svg"
                download="naroka-mind-logo-light.svg"
                className="text-xs font-medium text-[#B44108] hover:text-[#1F1713] underline underline-offset-2"
              >
                Wordmark SVG
              </a>
              <span className="text-[#A3A3A3]">·</span>
              <a
                href="/naroka-mind-logo-full-light.svg"
                download="naroka-mind-logo-full-light.svg"
                className="text-xs font-medium text-[#C2410C] hover:text-[#1F1713] underline underline-offset-2"
              >
                With Tagline SVG
              </a>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-xl border border-border bg-surface-muted/50">
          <div className="flex items-center gap-4">
            <img src="/favicon.svg" alt="NAROKA MIND app icon 48px" className="w-12 h-12" />
            <img src="/favicon.svg" alt="NAROKA MIND app icon 32px" className="w-8 h-8" />
            <img src="/favicon.svg" alt="NAROKA MIND favicon 16px" className="w-4 h-4" />
            <img src="/naroka-mind-logo-mark.svg" alt="NAROKA MIND transparent N mark" className="w-10 h-10" />
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <a
              href="/favicon.svg"
              download="naroka-mind-app-icon.svg"
              className="font-medium text-primary-text hover:underline"
            >
              Download App Icon SVG
            </a>
            <a
              href="/naroka-mind-logo-mark.svg"
              download="naroka-mind-logo-mark.svg"
              className="font-medium text-primary-text hover:underline"
            >
              Download Standalone N SVG
            </a>
          </div>
        </div>
      </Panel>

      <Panel className="p-6 space-y-5">
        <h2 className="font-display text-base font-semibold text-fg">
          Data Export & Retention Controls
        </h2>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3 border-b border-border">
          <div>
            <div className="text-sm font-medium text-fg">
              Export Research Knowledge Base
            </div>
            <p className="text-xs text-fg-muted mt-0.5">
              Download all metadata, analyses, comparisons, gaps, insights, and learning records as JSON.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={handleExport} loading={exporting}>
            <Download className="w-4 h-4" />
            Export JSON
          </Button>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
          <div>
            <div className="text-sm font-medium text-error">
              Delete All Workspace Data
            </div>
            <p className="text-xs text-fg-muted mt-0.5">
              Permanently deletes your uploaded PDFs, extracted pages, embeddings, conversations, comparisons, gaps, and insights.
            </p>
          </div>
          <Button variant="danger" size="sm" onClick={() => setConfirmClear(true)}>
            <Trash2 className="w-4 h-4" />
            Delete All Data
          </Button>
        </div>
      </Panel>

      <ConfirmDialog
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        onConfirm={handleClearData}
        title="Delete All Research Data"
        message="This action cannot be undone. Every uploaded PDF, analysis, conversation, comparison, gap, and insight tied to your account will be permanently deleted."
        confirmLabel="Permanently Delete"
        danger
        loading={clearing}
      />
    </div>
  );
}

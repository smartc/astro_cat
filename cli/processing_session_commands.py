"""Commands for managing user-created processing sets."""

import sys
from pathlib import Path

import click

from cli.utils import (
    load_app_config,
    setup_logging,
    handle_error,
    get_db_service,
    confirm_action,
    add_old_name
)
from processing_session_manager import ProcessingSessionManager


def register_commands(cli):
    """Register processing-set commands with main CLI."""

    @cli.group('processing-set')
    @click.pass_context
    def processing_set_group(ctx):
        """Manage user-created processing sets.

        Processing sets are user-created projects for organizing files
        for processing workflows (stacking, calibration, integration, etc.).
        """
        pass

    @processing_set_group.command('create')
    @click.argument('name')
    @click.option('--file-ids', '-f',
                  help='Comma-separated list of FITS file IDs (optional - can create an empty set)')
    @click.option('--notes', '-n', help='Processing notes (markdown format)')
    @click.option('--dry-run', is_flag=True, help='Show what would be created without actually creating')
    @click.pass_context
    def create(ctx, name, file_ids, notes, dry_run):
        """Create a new processing set with selected FITS files.

        NAME: Name for the processing set

        Examples:
            # Create a set with files
            python -m main processing-set create "NGC7000 LRGB" --file-ids "123,124,125,126"

            # Create with notes
            python -m main processing-set create "M31 LRGB" --file-ids "123,124" --notes "First attempt"

            # Create an empty set (for manually adding files later)
            python -m main processing-set create "M31 Archive" --notes "For importing old data"
        """
        config_path = ctx.obj['config_path']
        verbose = ctx.obj['verbose']

        try:
            # Parse comma-separated file IDs if provided
            file_ids_list = []
            if file_ids:
                try:
                    file_ids_list = [int(x.strip()) for x in file_ids.split(',')]
                except ValueError:
                    click.echo("✗ Invalid file IDs format. Use comma-separated integers.")
                    click.echo("  Example: --file-ids '123,124,125'")
                    sys.exit(1)

            config, cameras, telescopes, filter_mappings = load_app_config(config_path)
            setup_logging(config, verbose)

            db_service = get_db_service(config, cameras, telescopes, filter_mappings)
            processing_manager = ProcessingSessionManager(config, db_service)

            if dry_run:
                click.echo("Would create processing set:")
                click.echo(f"  Name:     {name}")
                click.echo(f"  File IDs: {file_ids_list if file_ids_list else 'None (empty set)'}")
                click.echo(f"  Notes:    {notes if notes else 'None'}")
                return

            session_info = processing_manager.create_processing_session(
                name=name,
                file_ids=file_ids_list,  # Can be empty list
                notes=notes
            )

            click.echo(f"✓ Created processing set: {session_info.id}")
            click.echo(f"  Name:   {session_info.name}")
            click.echo(f"  Folder: {session_info.folder_path}")
            click.echo(f"  Files:  {session_info.total_files}")

            if session_info.total_files == 0:
                click.echo(f"\n  Note: Empty set created. Add files using:")
                click.echo(f"    python -m main processing-set add-files {session_info.id} --file-ids '<ids>'")

        except Exception as e:
            handle_error(e, verbose)

    @processing_set_group.command('add-files')
    @click.argument('session_id', metavar='SET_ID')
    @click.option('--file-ids', '-f', required=True, help='Comma-separated list of FITS file IDs to add')
    @click.option('--dry-run', is_flag=True, help='Show what would be added without actually adding')
    @click.pass_context
    def add_files(ctx, session_id, file_ids, dry_run):
        """Add additional files to an existing processing set.

        Examples:
            python -m main processing-set add-files 20241201_120000_NGC7000 --file-ids "127,128,129"
        """
        config_path = ctx.obj['config_path']
        verbose = ctx.obj['verbose']

        try:
            # Parse file IDs
            try:
                file_ids_list = [int(x.strip()) for x in file_ids.split(',')]
            except ValueError:
                click.echo("✗ Invalid file IDs format. Use comma-separated integers.")
                sys.exit(1)

            config, cameras, telescopes, filter_mappings = load_app_config(config_path)
            setup_logging(config, verbose)

            db_service = get_db_service(config, cameras, telescopes, filter_mappings)
            processing_manager = ProcessingSessionManager(config, db_service)

            if dry_run:
                click.echo(f"Would add {len(file_ids_list)} files to set {session_id}")
                return

            if not processing_manager.add_files_to_session(session_id, file_ids_list):
                raise click.ClickException(f"Processing set not found: {session_id}")

            click.echo(f"✓ Added {len(file_ids_list)} files to set {session_id}")

        except Exception as e:
            handle_error(e, verbose)

    @processing_set_group.command('info')
    @click.argument('session_id', metavar='SET_ID')
    @click.option('--detailed', '-d', is_flag=True, help='Show detailed file information')
    @click.pass_context
    def info(ctx, session_id, detailed):
        """Show detailed information about a processing set.

        Examples:
            python -m main processing-set info 20241201_120000_NGC7000
            python -m main processing-set info 20241201_120000_NGC7000 --detailed
        """
        config_path = ctx.obj['config_path']
        verbose = ctx.obj['verbose']

        try:
            config, cameras, telescopes, filter_mappings = load_app_config(config_path)
            setup_logging(config, verbose)

            db_service = get_db_service(config, cameras, telescopes, filter_mappings)
            processing_manager = ProcessingSessionManager(config, db_service)

            session_info = processing_manager.get_processing_session(session_id)

            if not session_info:
                click.echo(f"✗ Processing set '{session_id}' not found")
                sys.exit(1)

            # Display session info
            click.echo()
            click.echo("=" * 70)
            click.echo("PROCESSING SET INFO")
            click.echo("=" * 70)
            click.echo(f"\nID:       {session_info.id}")
            click.echo(f"Name:     {session_info.name}")
            click.echo(f"Status:   {session_info.status}")
            click.echo(f"Created:  {session_info.created_at.strftime('%Y-%m-%d %H:%M')}")
            click.echo(f"Folder:   {session_info.folder_path}")

            click.echo(f"\nFiles:    {session_info.total_files} total")
            click.echo(f"  Lights: {session_info.lights}")
            click.echo(f"  Darks:  {session_info.darks}")
            click.echo(f"  Flats:  {session_info.flats}")
            click.echo(f"  Bias:   {session_info.bias}")

            if session_info.objects:
                click.echo(f"\nObjects:  {', '.join(session_info.objects)}")

            if session_info.notes:
                click.echo(f"\nNotes:\n{session_info.notes}")

            if detailed:
                click.echo("\n" + "-" * 70)
                click.echo("FILES:")
                # Note: Detailed file listing would require additional implementation
                click.echo("(Detailed file listing not yet implemented)")

            click.echo("=" * 70)

        except Exception as e:
            handle_error(e, verbose)

    @processing_set_group.command('update-status')
    @click.argument('session_id', metavar='SET_ID')
    @click.argument('status', type=click.Choice(['not_started', 'in_progress', 'complete']))
    @click.option('--notes', '-n', help='Optional notes about the status change')
    @click.pass_context
    def update_status(ctx, session_id, status, notes):
        """Update the status of a processing set.

        Examples:
            python -m main processing-set update-status 20241201_120000_NGC7000 in_progress
            python -m main processing-set update-status 20241201_120000_NGC7000 complete --notes "Final stack complete"
        """
        config_path = ctx.obj['config_path']
        verbose = ctx.obj['verbose']

        try:
            config, cameras, telescopes, filter_mappings = load_app_config(config_path)
            setup_logging(config, verbose)

            db_service = get_db_service(config, cameras, telescopes, filter_mappings)
            processing_manager = ProcessingSessionManager(config, db_service)

            processing_manager.update_session_status(session_id, status, notes)

            click.echo(f"✓ Updated set {session_id} status to: {status}")
            if notes:
                click.echo(f"  Notes: {notes}")

        except Exception as e:
            handle_error(e, verbose)

    @processing_set_group.command('notes')
    @click.argument('session_id', metavar='SET_ID')
    @click.argument('notes')
    @click.pass_context
    def update_notes(ctx, session_id, notes):
        """Update notes for a processing set.

        Examples:
            python -m main processing-set notes 20241201_120000_NGC7000 "Updated processing notes"
        """
        config_path = ctx.obj['config_path']
        verbose = ctx.obj['verbose']

        try:
            config, cameras, telescopes, filter_mappings = load_app_config(config_path)
            setup_logging(config, verbose)

            db_service = get_db_service(config, cameras, telescopes, filter_mappings)
            processing_manager = ProcessingSessionManager(config, db_service)

            info = processing_manager.get_processing_session(session_id)
            if not info:
                raise click.ClickException(f"Processing set not found: {session_id}")
            processing_manager.update_session_status(session_id, info.status, notes)

            click.echo(f"✓ Updated notes for set {session_id}")

        except Exception as e:
            handle_error(e, verbose)

    @processing_set_group.command('open')
    @click.argument('session_id', metavar='SET_ID')
    @click.pass_context
    def open_folder(ctx, session_id):
        """Open the processing set folder in file manager.

        Examples:
            python -m main processing-set open 20241201_120000_NGC7000
        """
        config_path = ctx.obj['config_path']
        verbose = ctx.obj['verbose']

        try:
            config, cameras, telescopes, filter_mappings = load_app_config(config_path)
            setup_logging(config, verbose)

            db_service = get_db_service(config, cameras, telescopes, filter_mappings)
            processing_manager = ProcessingSessionManager(config, db_service)

            session_info = processing_manager.get_processing_session(session_id)

            if not session_info:
                click.echo(f"✗ Processing set '{session_id}' not found")
                sys.exit(1)

            folder_path = Path(session_info.folder_path)

            if not folder_path.exists():
                click.echo(f"✗ Folder does not exist: {folder_path}")
                sys.exit(1)

            # Open folder based on platform
            import platform
            import subprocess

            system = platform.system()
            if system == 'Darwin':  # macOS
                subprocess.run(['open', str(folder_path)])
            elif system == 'Windows':
                subprocess.run(['explorer', str(folder_path)])
            else:  # Linux
                subprocess.run(['xdg-open', str(folder_path)])

            click.echo(f"✓ Opened folder: {folder_path}")

        except Exception as e:
            handle_error(e, verbose)

    @processing_set_group.command('delete')
    @click.argument('session_id', metavar='SET_ID')
    @click.option('--keep-files', is_flag=True, help='Keep the files and notes (remove only database records)')
    @click.option('--force', is_flag=True, help='Skip confirmation prompt')
    @click.pass_context
    def delete(ctx, session_id, keep_files, force):
        """Delete a processing set.

        By default, removes the database records, the set's folder and its notes.
        Use --keep-files to only remove database records.

        Examples:
            # Delete the set and all its files
            python -m main processing-set delete 20241201_120000_NGC7000

            # Delete only database records
            python -m main processing-set delete 20241201_120000_NGC7000 --keep-files

            # Skip confirmation
            python -m main processing-set delete 20241201_120000_NGC7000 --force
        """
        config_path = ctx.obj['config_path']
        verbose = ctx.obj['verbose']

        try:
            config, cameras, telescopes, filter_mappings = load_app_config(config_path)
            setup_logging(config, verbose)

            db_service = get_db_service(config, cameras, telescopes, filter_mappings)
            processing_manager = ProcessingSessionManager(config, db_service)

            if not force:
                action = "database records" if keep_files else "set, all its files (including final images) and its notes"
                if not confirm_action(f"Delete {action} for set {session_id}?"):
                    return

            found = processing_manager.delete_processing_session(
                session_id, remove_files=not keep_files, remove_notes=not keep_files)
            if not found:
                raise click.ClickException(f"Processing set not found: {session_id}")

            if keep_files:
                click.echo(f"✓ Removed database records for set {session_id}")
                click.echo("  Its files and notes were kept")
            else:
                click.echo(f"✓ Deleted set {session_id}, its files and its notes")

        except Exception as e:
            handle_error(e, verbose)

    @processing_set_group.command('archive')
    @click.argument('session_id', metavar='SET_ID')
    @click.pass_context
    def archive(ctx, session_id):
        """Archive a processing set (mark as complete and read-only).

        Examples:
            python -m main processing-set archive 20241201_120000_NGC7000
        """
        config_path = ctx.obj['config_path']
        verbose = ctx.obj['verbose']

        try:
            # Same as updating status to complete
            config, cameras, telescopes, filter_mappings = load_app_config(config_path)
            setup_logging(config, verbose)

            db_service = get_db_service(config, cameras, telescopes, filter_mappings)
            processing_manager = ProcessingSessionManager(config, db_service)

            processing_manager.update_session_status(session_id, 'complete', 'Archived')

            click.echo(f"✓ Archived set {session_id}")

        except Exception as e:
            handle_error(e, verbose)

    add_old_name(cli, processing_set_group, 'processing-session')

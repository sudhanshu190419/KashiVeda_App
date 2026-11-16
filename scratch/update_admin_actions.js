const fs = require('fs');
const filePath = 'C:/Projects/kashi-veda-admin/lib/actions/pandit-applications.ts';
let content = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');

const target = '    return {\n      ...(app as PanditApplicationDetail),\n      documents: signedDocuments,\n      reviewer_name: reviewerName,\n      selected_puja_names: selectedPujaNames,\n      selected_puja_offerings: selectedPujaOfferings,\n      pandit_profile_id: panditProfileId,\n    };';

const replacement = `    // 5. Lookup applicant avatar photo from profiles
    let avatarUrl: string | null = null;
    if (app.user_id) {
      const { data: userProf } = await supabase
        .from("profiles")
        .select("avatar_url")
        .eq("id", app.user_id)
        .maybeSingle();
      if (userProf?.avatar_url) {
        avatarUrl = userProf.avatar_url;
      }
    }

    // 6. Lookup applicant profile videos from pandit_profile_videos
    let profileVideos: any[] = [];
    if (app.user_id) {
      const { data: videoRows } = await supabase
        .from("pandit_profile_videos")
        .select("*")
        .eq("user_id", app.user_id)
        .order("display_order", { ascending: true })
        .order("created_at", { ascending: true });

      if (videoRows && videoRows.length > 0) {
        profileVideos = await Promise.all(
          videoRows.map(async (v) => {
            let signedUrl: string | null = null;
            if (v.storage_path) {
              try {
                const { data: signData } = await supabase.storage
                  .from("pandit-videos")
                  .createSignedUrl(v.storage_path, 3600);
                signedUrl = signData?.signedUrl || null;
              } catch {
                // ignore
              }
            }
            return {
              ...v,
              signed_url: signedUrl,
            };
          })
        );
      }
    }

    return {
      ...(app as PanditApplicationDetail),
      avatar_url: avatarUrl,
      videos: profileVideos,
      documents: signedDocuments,
      reviewer_name: reviewerName,
      selected_puja_names: selectedPujaNames,
      selected_puja_offerings: selectedPujaOfferings,
      pandit_profile_id: panditProfileId,
    };`;

if (content.includes(target)) {
  content = content.replace(target, replacement);
  fs.writeFileSync(filePath, content, 'utf8');
  console.log('Successfully updated pandit-applications.ts');
} else {
  console.error('Target not found!');
}

const fs = require('fs');
const filePath = 'C:/Projects/kashi-veda-admin/components/admin/pandit-applications/application-detail-view.tsx';
let content = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');

// 1. Add Video icon import
content = content.replace(
  '  Award,\n  ShieldCheck,',
  '  Award,\n  ShieldCheck,\n  Video,'
);

// 2. Add Avatar in Section 1
const section1Target = '          <CardContent className="space-y-3.5 text-sm">\n            <div className="flex justify-between py-1.5 border-b border-border/40">';
const section1Replacement = `          <CardContent className="space-y-3.5 text-sm">
            {/* Applicant Consecrated Photo */}
            {application.avatar_url ? (
              <div className="flex items-center gap-4 py-2 border-b border-border/40">
                <img
                  src={application.avatar_url}
                  alt={application.full_name}
                  className="w-16 h-16 rounded-full object-cover border-2 border-primary/40 shadow-sm"
                />
                <div>
                  <span className="text-xs font-semibold text-foreground block">
                    Consecrated Profile Photo
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Active on Devotee Discovery &amp; Live Video Calling
                  </span>
                </div>
              </div>
            ) : null}

            <div className="flex justify-between py-1.5 border-b border-border/40">`;

content = content.replace(section1Target, section1Replacement);

// 3. Add Videos Section before Section 4 (Review History)
const section4Target = '      {/* Section 4: Audit & Review History */}';
const videoSection = `      {/* Section 3.5: Submitted Vedic Recitation Videos */}
      <Card className="border-border/60 shadow-sm">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Video className="h-5 w-5 text-primary" />
            <CardTitle className="text-base">Submitted Vedic Recitation Videos</CardTitle>
          </div>
          <CardDescription className="text-xs">
            Review applicant's authentic Vedic recitation and chanting proof (max 3 videos, 90s, MP4)
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!application.videos || application.videos.length === 0 ? (
            <div className="text-xs text-muted-foreground p-4 bg-muted/20 rounded-md border border-border/40 text-center">
              No Vedic recitation videos submitted with this application.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {application.videos.map((vid, idx) => (
                <div
                  key={vid.id || idx}
                  className="rounded-lg border border-border/60 bg-muted/20 p-4 space-y-3 flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-foreground truncate">
                        {vid.title}
                      </span>
                      <Badge variant="outline" className="text-[10px] shrink-0 border-primary/30 text-primary">
                        MP4
                      </Badge>
                    </div>

                    <div className="flex flex-wrap gap-1.5 mt-2">
                      <Badge variant="secondary" className="text-[10px]">
                        ⏱ {Math.round(vid.duration_seconds)}s / 90s
                      </Badge>
                      <Badge variant="secondary" className="text-[10px]">
                        💾 {(vid.file_size_bytes / (1024 * 1024)).toFixed(1)} MB
                      </Badge>
                      {vid.video_codec ? (
                        <Badge variant="outline" className="text-[10px]">
                          {vid.video_codec}
                        </Badge>
                      ) : null}
                    </div>

                    {vid.signed_url ? (
                      <div className="mt-3">
                        <video
                          src={vid.signed_url}
                          controls
                          preload="metadata"
                          className="w-full rounded-md max-h-48 bg-black/90 object-contain shadow-inner"
                        />
                      </div>
                    ) : (
                      <div className="mt-3 text-xs text-muted-foreground italic p-3 text-center bg-muted/40 rounded">
                        Secure video streaming link unavailable
                      </div>
                    )}
                  </div>

                  {vid.signed_url && (
                    <div className="pt-2">
                      <Button variant="outline" size="sm" asChild className="w-full gap-2 text-xs">
                        <a href={vid.signed_url} target="_blank" rel="noopener noreferrer">
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>Open Video in New Tab</span>
                        </a>
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Section 4: Audit & Review History */}`;

content = content.replace(section4Target, videoSection);

fs.writeFileSync(filePath, content, 'utf8');
console.log('Successfully updated application-detail-view.tsx');

